"""Refs go stale several times a second. By name each control is looked up at the moment it is pressed; by ref the oracle
reads again until a press lands. Pressing another card, or one card twice, fails."""


async def setup(env):
    pass


async def oracle(env):
    wanted = [env.variant["first"], env.variant["second"]]
    await env.act("open", url=env.origin + "/board.html")
    if env.on("computer_named_controls"):
        for name in wanted:     # a redraw between finding and pressing stops the step and nothing is pressed: try again
            for _ in range(8):
                control = {"role": "button", "name": f"Pin {name}"}
                if not (await env.act("steps", steps=[{"action": "click", "control": control}])).get("code"):
                    break
        return
    for name in wanted:
        for _ in range(8):
            page = (await env.act("read"))["text"]
            if f"button Pin {name}" not in page:    # read in the middle of a redraw, when a card can be missing: read again
                continue
            if not (await env.act("click", ref=env.ref(page, f"button Pin {name}"))).get("code"):
                break


async def evaluate(env):
    v = env.variant
    done = await env.page_has(f"Pinned: {v['first']}, {v['second']}")
    return 1.0 if done and not await env.page_has(f"Pinned: {v['first']}, {v['second']},") else 0.0
