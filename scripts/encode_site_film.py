"""Encode the website launch film from a master video and an audio file.

    python scripts/encode_site_film.py VIDEO AUDIO OUT_DIR [--portrait]

VIDEO  the picture (its own audio, if any, is ignored)
AUDIO  any file with the soundtrack (wav, mp3, mp4 ...); this is the only place the music comes from
OUT_DIR gets opening.mp4 + opening.webm (landscape) or portrait.mp4 + portrait.webm (--portrait)

Output is 30 fps. Landscape: 1920x1080, about 13 MB. Portrait: 720x1280, about 8 MB.
Needs ffmpeg with libx264, libsvtav1 and libopus on PATH. To swap the music, rerun with the new
AUDIO and copy the four files into docs/assets/film/.
"""
import os
import subprocess
import sys


def run(args):
    subprocess.run(args, check=True)


def main():
    argv = [a for a in sys.argv[1:] if a != "--portrait"]
    portrait = "--portrait" in sys.argv[1:]
    if len(argv) != 3:
        sys.exit(__doc__)
    video, audio, out = argv
    os.makedirs(out, exist_ok=True)
    name = "portrait" if portrait else "opening"
    scale = "scale=720:1280:flags=lanczos," if portrait else ""
    bitrate = "2000k" if portrait else "3550k"
    src = ["-i", video, "-i", audio, "-map", "0:v", "-map", "1:a", "-shortest", "-r", "30"]
    log = os.path.join(out, name + "-pass")
    mp4 = os.path.join(out, name + ".mp4")
    webm = os.path.join(out, name + ".webm")
    x264 = ["-vf", scale + "format=yuv420p", "-c:v", "libx264", "-preset", "slow", "-profile:v", "high", "-b:v", bitrate]
    run(["ffmpeg", "-v", "error", "-y", "-i", video, "-r", "30", "-vf", scale + "format=yuv420p"] + x264[2:] + ["-pass", "1", "-passlogfile", log, "-an", "-f", "null", os.devnull])
    run(["ffmpeg", "-v", "error", "-y"] + src + x264 + ["-pass", "2", "-passlogfile", log, "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", mp4])
    run(["ffmpeg", "-v", "error", "-y"] + src + ["-vf", scale + "format=yuv420p10le", "-c:v", "libsvtav1", "-preset", "5", "-crf", "36",
        "-svtav1-params", "tune=0:film-grain=0", "-pix_fmt", "yuv420p10le", "-c:a", "libopus", "-b:a", "80k", webm])
    for f in (mp4, webm):
        print(f, round(os.path.getsize(f) / 1e6, 1), "MB")


if __name__ == "__main__":
    main()
