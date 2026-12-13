"""Job Tracker's card for the New chat screen: three figures. The card is data, never markup: the app draws
it in its own style (see skill_templates/build-home-card/SKILL.md). It starts off until the person adds it in Customize."""
from core import tab_api

api = tab_api.for_tab(__package__)
STAGES = ("applied", "interview", "offer")


def home_cards(user):
    roles = api.read_json("roles.json", {}).get(user, [])
    count = {stage: sum(1 for role in roles if role.get("stage") == stage) for stage in STAGES}
    if not roles:
        return []
    return [{"id": "pipeline", "title": "Job Tracker", "kind": "figures",
             "figures": [{"value": count["applied"] + count["interview"] + count["offer"], "label": "applied"},
                         {"value": count["interview"], "label": "interviews"},
                         {"value": count["offer"], "label": "offer", "tone": "ok" if count["offer"] else "default"}]}]
