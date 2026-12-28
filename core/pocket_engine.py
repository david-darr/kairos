"""Pocket TTS (Kyutai, CC-BY 4.0) on onnxruntime alone: words in, 24 kHz sound out while it is still being made.

Kyutai's own package needs PyTorch, which Kairos does not ship. This drives the same October 2026 English model from four
compressed ONNX graphs (weights in 7 bits, one scale per column, so a processor without VNNI computes them exactly): text
to vectors, the network that writes one 80 ms frame of sound code at a time, the step that turns its thought into that
code, and the decoder from code to sound. The rules around them (temperature, when a sentence ends, how text is cut,
the 5 ms fade in) are the published package's. A voice is the network's memory after hearing that speaker; it only fits
the weights it was made with.

One processor thread: the steps are small and run one after another, and a second thread made it slower on every machine
tried. The state is passed in and out, so several sentences can be spoken at the same time by one engine.
"""
import json
import math
import re
import unicodedata

import numpy as np

SAMPLE_RATE = 24000
FRAME_RATE = 12.5
END_LEVEL = -4.0                    # the network's own "that was the last frame" score
TEMPERATURE = 0.3
MIN_FRAMES = 6                      # an end before this is a false one
MAX_TOKENS = 50                     # longer pieces lose words, so text is cut to fit
_FILL = {"nan": np.nan, "zeros": 0, "ones": 1, "empty": 0}


class Tokenizer:
    """The model's own word pieces, by the best-scoring split (what sentencepiece does), without that library."""

    def __init__(self, pieces: list, scores: list, kinds: list, unknown: int):
        self.ids = {piece: i for i, piece in enumerate(pieces) if kinds[i] == 1}
        self.bytes = {int(piece[3:5], 16): i for i, piece in enumerate(pieces) if kinds[i] == 6}
        self.scores, self.unknown = scores, unknown
        self.longest = max(map(len, self.ids))
        self.lowest = min(scores[i] for i in self.ids.values()) - 10

    def encode(self, text: str) -> list[int]:
        text = "\u2581" + " ".join(unicodedata.normalize("NFKC", text).split()).replace(" ", "\u2581")
        size = len(text)
        best = [(0.0, 0, None)] + [(-math.inf, 0, None)] * size
        for start in range(size):
            for end in range(start + 1, min(size, start + self.longest) + 1):
                piece = self.ids.get(text[start:end])
                if piece is None and end > start + 1:
                    continue
                score = best[start][0] + (self.lowest if piece is None else self.scores[piece])
                if score > best[end][0]:
                    best[end] = (score, start, piece)
        groups, end = [], size
        while end:
            _, start, piece = best[end]
            if piece is not None:
                groups.append([piece])
            else:
                groups.append([self.bytes.get(b, self.unknown) for b in text[start:end].encode()] if self.bytes else [self.unknown])
            end = start
        return [i for group in reversed(groups) for i in group]


def prepare(text: str) -> str:
    """As the model was trained: one line, a capital first, an end mark last."""
    text = " ".join(str(text).replace("\u2019", "'").replace("\u2018", "'").split())
    text = re.sub(r"([.!?\u2026])\s*[,;:]", r"\1", text)
    if not re.search(r"\w", text):
        return ""
    text = text[0].upper() + text[1:]
    core = text.rstrip("\"'\u201d)]\u00bb ")
    if core and core[-1] not in ".!?\u2026":
        weak = core.rstrip(",;:-\u2013\u2014 ")
        text = weak + "." + text[len(core):].strip() if weak != core else text.rstrip() + "."
    return text


def pieces(text: str, count) -> list[str]:
    """Text in parts of at most MAX_TOKENS, cut at a sentence, else a clause, else a word. `count` is the token counter."""
    if count(text) <= MAX_TOKENS:
        return [text]
    for cut in (r"(?<=[.!?\u2026])\s+", r"(?<=[,;:\u2014])\s+", r"\s+"):
        parts = [p for p in re.split(cut, text) if p]
        if len(parts) > 1:
            out: list[str] = []
            for part in parts:
                if out and count(out[-1] + " " + part) <= MAX_TOKENS:
                    out[-1] += " " + part
                else:
                    out.append(part)
            return [p for part in out for p in (pieces(part, count) if len(out) > 1 else [part])]
    middle = len(text) // 2                    # one very long word
    return pieces(text[:middle], count) + pieces(text[middle:], count) if middle else [text]


class PocketEngine:
    """`paths`: text, main, flow, decoder, config (json) and voices (npz), in that order (core/speech_optional.py)."""

    def __init__(self, *paths: str):
        import onnxruntime as ort
        text, main, flow, decoder, config, self._voices_path = paths
        options = ort.SessionOptions()
        options.intra_op_num_threads = options.inter_op_num_threads = 1
        self._text, self._main, self._flow, self._decoder = (
            ort.InferenceSession(p, sess_options=options, providers=["CPUExecutionProvider"]) for p in (text, main, flow, decoder))
        with open(config, encoding="utf-8") as handle:
            data = json.load(handle)
        self.tokenizer = Tokenizer(**data["tokenizer"])
        self._main_state, self._decoder_state = data["main_state"], data["decoder_state"]
        self._voices: dict = {}
        self._random = np.random.default_rng()

    @staticmethod
    def _fresh(manifest: list) -> dict:
        return {e["name"]: np.full(e["shape"], _FILL[e["fill"]], np.dtype(e["dtype"])) for e in manifest}

    def _voice(self, name: str) -> dict:
        state = self._voices.get(name)
        if state is None:
            state = self._fresh(self._main_state)
            with np.load(self._voices_path, allow_pickle=False) as packed:
                for e in self._main_state:
                    if e["key"] == "cache":
                        heard = packed[f"{name}|{e['module']}|cache"]
                        state[e["name"]][:, :, :heard.shape[2]] = heard
                    elif e["key"] == "step":
                        state[e["name"]][:] = packed[f"{name}|{e['module']}|offset"]
            self._voices[name] = state
        return state                            # never written to: every run hands back new arrays

    def _think(self, state: dict, frame, words):
        out = self._main.run(None, {"sequence": frame, "text_embeddings": words, **state})
        return out[0], float(out[1].ravel()[0]), {f"state_{i}": x for i, x in enumerate(out[2:])}

    def stream(self, text: str, voice: str, stopped=lambda: False):
        """float32 pieces of sound, the first after one 80 ms frame. `stopped` is asked before each frame."""
        text = prepare(text)
        if not text:
            return
        for part in pieces(text, lambda t: len(self.tokenizer.encode(t))):
            yield from self._say(prepare(part), voice, stopped)

    def _say(self, text: str, voice: str, stopped):
        ids = np.array([self.tokenizer.encode(text)], dtype=np.int64)
        # A sentence that never says it is finished stops here: the package's own limit for this many words.
        most = math.ceil((ids.shape[1] / 3 + 2) * FRAME_RATE)
        after = (3 if len(text.split()) <= 4 else 1) + 2
        no_frame, no_words = np.zeros((1, 0, 32), np.float32), np.zeros((1, 0, 1024), np.float32)
        _, _, state = self._think(self._voice(voice), no_frame, self._text.run(None, {"token_ids": ids})[0])
        sound = self._fresh(self._decoder_state)
        frame = np.full((1, 1, 32), np.nan, np.float32)          # NaN is the model's "start"
        waiting, ending, first = [], None, True
        zero, one = np.zeros((1, 1), np.float32), np.ones((1, 1), np.float32)

        def decode():
            nonlocal sound, first
            out = self._decoder.run(None, {"latent": np.concatenate(waiting, 1), **sound})
            sound = {f"state_{i}": x for i, x in enumerate(out[1:])}
            waiting.clear()
            samples = out[0].ravel()
            if first:                                            # a fresh decoder starts with a small click
                samples[:120] *= np.linspace(0, 1, 120, dtype=np.float32)
                first = False
            return samples

        for step in range(most):
            if stopped():
                return
            thought, end, state = self._think(state, frame, no_words)
            if ending is None and end > END_LEVEL and step >= MIN_FRAMES:
                ending = step
            if ending is not None and step >= ending + after:
                break
            noise = self._random.normal(0, TEMPERATURE ** .5, (1, 32)).astype(np.float32)
            frame = (noise + self._flow.run(None, {"c": thought, "s": zero, "t": one, "x": noise})[0])[None].astype(np.float32)
            waiting.append(frame)
            if first or len(waiting) >= 2:
                yield decode()
        if waiting:
            yield decode()
