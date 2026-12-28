"""A control that is not there yet, then there but disabled. With computer_named_controls on, one steps call waits for it
by name; without it, a fixed wait and a second read."""


async def setup(env):
    pass


async def oracle(env):
    name = f"Open {env.variant['month']} report"
    await env.act("open", url=env.origin + "/reports.html")
    if env.on("computer_named_controls"):
        await env.act("steps", steps=[
            {"action": "click", "control": {"role": "button", "name": "Load reports"}},
            {"action": "wait", "control": {"role": "button", "name": name}, "until": "enabled", "seconds": 8},
            {"action": "click", "control": {"role": "button", "name": name}}])
        return
    page = (await env.act("read"))["text"]
    await env.act("steps", steps=[{"action": "click", "ref": env.ref(page, "button Load reports")},
                                  {"action": "wait", "seconds": 2}])
    page = (await env.act("read"))["text"]
    await env.act("click", ref=env.ref(page, "button " + name))


async def evaluate(env):
    return 1.0 if await env.page_has("Opened: " + env.variant["month"]) else 0.0
