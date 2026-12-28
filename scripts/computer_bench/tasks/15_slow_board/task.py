"""One page with both of the things a control by name is for: a button that works only later, and a list whose refs go
stale several times a second. The short try for a real model: one run shows whether it uses names and gets it right."""


async def setup(env):
    pass


async def oracle(env):
    pins = [env.variant["first"], env.variant["second"]]
    await env.act("open", url=env.origin + "/cards.html")
    if env.on("computer_named_controls"):
        named = lambda name: {"role": "button", "name": name}
        await env.act("steps", steps=[{"action": "click", "control": named("Load cards")},
                                      {"action": "wait", "control": named(f"Pin {pins[0]}"), "seconds": 8}])
        for name in pins:       # a redraw between finding and pressing stops the step and nothing is pressed: try again
            for _ in range(8):
                if not (await env.act("steps", steps=[{"action": "click", "control": named(f"Pin {name}")}])).get("code"):
                    break
        await env.act("steps", steps=[{"action": "wait", "control": named("Keep these cards"), "until": "enabled", "seconds": 8},
                                      {"action": "click", "control": named("Keep these cards")}])
        return
    page = (await env.act("read"))["text"]
    await env.act("steps", steps=[{"action": "click", "ref": env.ref(page, "button Load cards")}, {"action": "wait", "seconds": 2}])
    for name in pins:
        for _ in range(8):
            page = (await env.act("read"))["text"]
            if f"button Pin {name}" in page and not (await env.act("click", ref=env.ref(page, f"button Pin {name}"))).get("code"):
                break
    await env.act("wait", seconds=1)
    page = (await env.act("read"))["text"]
    await env.act("click", ref=env.ref(page, "button Keep these cards"))


async def evaluate(env):
    v = env.variant
    return 1.0 if await env.page_has(f"Kept: {v['first']}, {v['second']}.") else 0.0
