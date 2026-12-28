"""What a connected app's tool does beyond reading: whether it spends, what it costs in the app's own words, and whether the
same paid request is still unanswered (host feature `connector_paid_calls`; specs/connector-results.md).

One part for every connected app and every kind of model: core/mcp_bridge.py asks it for the calls Kairos makes, core/brain.py
for the calls Claude Code makes, core/app_views.py for those of an app's own page.

- `spends()`: two levels. An app that surely counts credits (`counts_credits`: Kairos knows it, it offers a balance, credits or a price
  estimate of its own, or the person marked it) is strict as a whole: every call asks unless it is known to be a look (`known_look`): by
  name, for the apps Kairos knows, or because its server marks it read-only, it is named for looking, nothing in its name, words or
  fields speaks of making, starting, sending, moving or money, and it is still exactly what the person accepted, marks included. In
  every other app each tool is judged by itself: any word about cost in its name, words or fields makes that one ask (`_costs_something`)
  and no other. An app's words only ever make this stricter. An app whose list did not come is asked about. This is the one rule for
  every surface: the chat's gate, a bot's level, Claude Code's hook, an app's own page and Studio.
- What cannot be seen from outside stays open: an app that never says that something costs (`cannot_tell`, for Settings).
- `question()`: what the person sees before such a call: the app, what is about to be made, the price and what is left. It is
  asked every time, at Full access and in Auto too. The price is only ever the app's own answer to its own price tool, for
  the same request; when that cannot be had the question says that it is unknown. Kairos and a model never work one out.
- Asking for a price tells the app nothing new: words in the request go out as letters of the same length, and a request that
  names a web address or a file is not priced beforehand.
- `going_out()` and `ended()`: a paid request that got no answer is written down. The same one again is a new question that
  says so; nothing repeats it by itself.
"""
import asyncio
import hashlib
import json
import logging
import os
import re
import threading
import time
import unicodedata
import uuid
from datetime import datetime
from typing import Optional
from urllib.parse import urlsplit

from core import accounts
from core.atomic_io import read_store, write_json_atomic

logger = logging.getLogger(__name__)

FEATURE = "connector_paid_calls"
PRICE_SECONDS = 20
PRICE_GOOD_SECONDS = 60         # after a longer wait for the person the price is read again before the request goes out
KEEP_SECONDS = 14 * 86400
MAX_ROWS = 300
ROUNDS = 3
CHOICES = [{"id": "once", "label": "Allow once", "behavior": "allow", "scope": "once"},
           {"id": "reject", "label": "Deny", "behavior": "deny", "scope": "once"}]

_LOCK = threading.RLock()
_ASKED: dict[tuple, float] = {}
_LEFT: dict[tuple, dict] = {}   # (account, connector id) -> what its balance tool last said, for the list of accounts

_WORD = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+")
_PAID = re.compile(r"(?i)\b(?:costs?|spends?|uses?|charges?|charged|bills?|billed|consumes?|deducts?)\b[^.;]{0,40}\b(?:credits?|money|usd|eur|"
                   r"dollars?|euros?|per\s+(?:second|minute|hour)|by\s+the\s+(?:second|minute|hour)|your\s+(?:card|balance|plan))\b|"
                   r"\bpaid\b|\bcredits?\b|\bplaces? an order\b|\bcosts?\s+(?:[$€£]\s?)?\d")
_MAKES = frozenset("generate render upscale animate train restyle remix dub transcribe separate enhance".split())     # makes something, whatever stands beside it
_MAY_MAKE = frozenset("create make edit run start launch submit execute convert extend change swap replace compose draw sing recreate produce".split())
_MADE = frozenset("image images picture pictures photo video videos clip clips audio music song speech voice sound sounds 3d model shot shots film "
                  "preset avatar portrait stems moodboard ad ads batch animation render".split())
_MEDIA = frozenset("image images picture pictures photo photos video videos film clip clips animation audio music song songs speech voice sound sounds".split())
# A look of an app nobody knows: its name begins with one of these, and neither its name nor its words have one of those below.
_LOOK_FIRST = frozenset("list get show search read find status".split())
_ACTS = re.compile(r"(?i)\b(?:mak(?:e|es|er|ing)|made|creat\w*|generat\w*|render\w*|produc(?:e|es|ed|ing|tion)|upscal\w*|animat(?:e|es|ed|ing)|train(?:s|ed|ing)?|"
                   r"restyl\w*|remix\w*|dub(?:s|bed|bing)?|transcri\w*|separat(?:e|es|ing)|enhanc\w*|edit(?:s|ed|ing)?|convert\w*|extend\w*|compos(?:e|es|ed|ing)|draw(?:s|ing|n)?|"
                   r"sing(?:s|ing)?|recreat\w*|swap\w*|replac\w*|start(?:s|ed|ing)?|launch\w*|runs?|running|submit\w*|execut\w*|trigger\w*|queue[sd]?|begin(?:s|ning)?|schedul\w*|"
                   r"activat\w*|deploy(?:s|ed|ing)?|order(?:s|ed|ing)?|book(?:s|ed|ing)|reserv\w*|rent(?:s|ed|ing|al)?|send(?:s|ing)?|sent|post(?:ed|ing)?|publish\w*|shar(?:e|es|ed|ing)|"
                   r"invit\w*|notif\w*|upload\w*|mov(?:e|es|ed|ing)|transfer\w*|delet\w*|remov\w*|updat(?:e|es|ing)|writ(?:e|es|ing)|chang(?:e|es|ing)|modif\w*|cancel\w*|"
                   r"add(?:s|ing)?|insert\w*|apply|applies|approv\w*|confirm\w*|import(?:s|ed|ing)?|export(?:s|ed|ing)?|clon(?:e|es|ed|ing)|duplicat\w*|"
                   r"archiv\w*|enrich\w*|unlock\w*|reveal\w*|restor\w*|reset\w*|merg(?:e|es|ing)|cop(?:y|ies|ying)|sav(?:e|es|ing)|stor(?:es|ing)|assign\w*|enabl\w*|disabl\w*|"
                   r"regist(?:er|ers|ering)|claim\w*|join(?:s|ing)?|accept(?:s|ing)?|reject(?:s|ing)?|comment(?:s|ing)? on|sign(?:s|ing)? (?:up|in)|request(?:s|ing)|advertis\w*|"
                   r"to your (?:audience|followers|customers|subscribers))\b")
_MONEY = re.compile(r"(?i)\b(?:credits?|cost\w*|pric(?:e|es|ed|ing|ey)|charg\w*|bill(?:s|ed|ing|able)?|pay\w*|paid|spen[dt]\w*|fees?|money|balances?|budget\w*|quotas?|buy\w*|"
                    r"bought|purchas\w*|deduct\w*|consum\w*|usd|eur|gbp|dollars?|euros?|coins?|tokens|points|subscri\w*|checkout|refund\w*|redeem\w*|donat\w*|invoic\w*|"
                    r"meter(?:ed|ing|s)|premium|plans?|licen[cs]\w*|allowances?|units?|per (?:match|query|request|call|result|search|lookup|record|row|item|page|use|hit)|"
                    r"wallet\w*|top[ -]?up\w*)\b|[$€£]")
_METERED = re.compile(r"(?i)\b(?:meter(?:ed|ing|s)|premium|billable|per (?:match|query|request|call|search|lookup|use|hit))\b")      # said of asking itself
_NOT_IN_A_NAME = frozenset("set add put update change write report open use do call book order post mark select pick export import apply push sync".split())
# A field that makes a look do more: get_clip(generate: true).
_DOES = frozenset("generate create make start run render submit send buy spend pay confirm upscale publish delete execute launch charge order".split())
_DOES_ALONE = _DOES - {"start", "run", "order"}      # a field called "start" or "order" is a page of a list, or how it is sorted
_PRICE = frozenset("estimate quote price prices pricing cost costs".split())
_PRICE_BESIDE = frozenset("get read show find list for of the a an credit credits total".split())
_LEFT_ONLY = frozenset("get read show my account workspace user balance credits credit left remaining available current".split())
# One tool's own words about cost, in an app that is not known to count credits. Generous: whatever could mean that this call costs. `_SAYS` holds
# for every tool; `_THINGS` are words that a tool which only looks also uses for what it finds (the price of a flight).
_SAYS = re.compile(r"(?i)\b(?:costs?|costing|costly|incur(?:s|red|ring)?|fees?|surcharges?|charg(?:e|es|ed|ing|eable)|bill(?:ed|able)|bills you|metered|premium|paid|credits?|"
                   r"purchas(?:e|es|ed|ing)|buy(?:s|ing)?|top[- ]?ups?|billing (?:applies|is|per)|debit(?:s|ed|ing)?(?! cards?)|usage[- ]based|(?:compute|processing|api) units?|"
                   r"(?:this|tool|calls?|requests?|usage) (?:is|are)(?: not|n't) free(?!\s*(?:of|text|form)\b|\s*:\s*(?:busy|slots?|times?)\b))\b|(?:^|[.;]\s*)not free\b(?!\s*(?:of|text|form)\b|\s*:\s*(?:busy|slots?|times?)\b)")
_THINGS = re.compile(r"(?i)\b(?:pric(?:e|es|ed|ing|ey)|pay(?:s|ing|able|ments?)?|wallet|money)\b")
_AMOUNT = re.compile(r"(?i)[$€£¥₹₩]\s?\d|\bRs\.?\s?\d|\b\d[\d.,]*\s?cr\b|\d\s?(?:[€£¢₹₩元円원]|(?:usd|eur|gbp|chf|dollars?|euros?|cents?)\b)")
# "counts against your quota", "uses 40 tokens", "1 unit is taken": what is used up, by a word that says so. "Use the page token" says nothing.
_USED_UP = re.compile(r"(?i)\b(?:counts?|counted|counting|deduct\w*|consum\w*|draws?|drawn|taken?|uses?|used|using|burns?|spen[dt]\w*|subtract\w*)\b[^.;\n]{0,40}\b(?:your|the|account|monthly|daily|"
                      r"workspace|team|api|usage)(?:'s)?\s+(?:\w+\s+)?(?:quotas?|allowance|allotment|budget|plan|usage limits?|balance)\b|"
                      r"\b(?:uses?|using|consum\w*|burns?|spen[dt]\w*|deduct\w*|takes?|requires?)\s+(?:\w+\s+){0,3}\d[\d,.]*\s+(?:\w+\s+)?(?:tokens?|points?|units?|coins?|gems?|minutes)\b|"
                      r"\b\d[\d,.]*\s+(?:\w+\s+)?(?:tokens?|points?|units?|coins?|gems?|minutes)\b[^.;\n]{0,20}\b(?:taken|deducted|consumed|charged|spent)\b|"
                      r"\b(?:uses?|counts?|consum\w*|deducts?|takes?|requires?|needs?|spends?)\b[^.;\n]{0,50}\b(?:monthly|daily|remaining|included)\s+(?:\w+\s+)?(?:generations?|renders?|exports?|searches|requests)\b(?!\s+of (?:the|an?) (?:page|site|website|last|past|previous)\b)")
# A tool that surely reads names costs also for what it finds ("lists invoices, paid or not"): there only words that say that the call itself costs.
_THE_CALL_COSTS = re.compile(
    r"(?i)\b(?:costs?|costing|charges?|uses?|using|takes?|spends?|consumes?|deducts?|burns?|requires?|needs?)\s+(?:\w+\s+){0,5}(?:credits?\b|money\b|[$€£¥₹₩]\s?\d|\d[\d.,]*\s?(?:cr|usd|eur|gbp|chf|dollars?|euros?|cents?)\b)|"
    r"\b\d[\d.,]*\s?(?:credits?|cr)\b|\bcredits? (?:per|for each|each)\b|[$€£¥₹₩]\s?\d[\d.,]*\s*(?:per|an?|each|for each|/)\s*(?:[\d.,]+k?\s*|million\s+)?(?:seconds?|minutes?|calls?|requests?|search(?:es)?|quer(?:y|ies)|images?|runs?|uses?|lookups?|results?|tokens?)\b|\bincurs?\b|\bincurring\b|\byou(?:'ll| will| are| may)? (?:be |get )?(?:charged|billed)\b|"
    r"\b(?:this|it|calls?|requests?|search(?:es)?|quer(?:y|ies)|usage|lookups?)\b[^.;\n]{0,30}\b(?:is|are|gets?|be) (?:charged|billed|metered|billable)\b|\b(?:premium|paid) (?:feature|tool|api|call|request|search|function|lookup)s?\b|"
    r"\d[\d.,]*\s?(?:(?:usd|eur|gbp|chf|dollars?|euros?|cents?)\b|[€£¢])\s*(?:per|an?|each|for each|/)\s*(?:second|minute|call|request|search|query|image|run|use|lookup|result|token)s?\b|"
    r"\bbilling applies\b|\bdebits? (?:your|the)\b|\busage[- ]based (?:pricing|billing)\b|\bconsum\w* (?:\w+ ){0,2}(?:compute|processing|api) units\b|"
    r"\b(?:this|tool|calls?|requests?|usage) (?:is|are)(?: not|n't) free\b(?!\s*(?:of|text|form)\b|\s*:\s*(?:busy|slots?|times?)\b)|(?:^|[.;]\s*)not free\b(?!\s*(?:of|text|form)\b|\s*:\s*(?:busy|slots?|times?)\b)|\bcosts? (?:vary|varies|depends?)\b|"
    r"(?:クレジット|ポイント|トークン|枠)[^。\n]{0,12}消費|消費(?:します|され)|\b(?:расходу\w*|трат\w*|использу\w*)\b[^.;\n]{0,20}\b(?:квот\w*|кредит\w*|балл\w*)|"
    r"\b(?:kredi|kota)\w*[^.;\n]{0,20}\b(?:harca|kullan|tüket|düş)\w*|क्रेडिट[^।.\n]{0,20}(?:खर्च|लगत|लगें|कट|उपयोग)|शुल्क[^।.\n]{0,12}(?:लगत|लगेग|लागू)|"
    r"(?:يستهلك|تستهلك|يخصم|تخصم|يكلف|تكلف|تُطبق رسوم|تطبق رسوم)|"
    r"\b(?:costs? (?:extra|money)|(?:fees?|charges?|costs?) (?:may |will )?appl(?:y|ies)|bills? you)\b|"
    r"\b(?:kostet|kostenpflichtig\w*|abgerechnet|coûte(?:nt)?|payante?s?|consomme(?:nt)?\b[^.;\n]{0,20}\bcrédits?|cuesta[n]?|cobra(?:n|rá)?|consume(?:n|m)?\b[^.;\n]{0,20}\bcréditos?|custa[m]?|costano?|addebit\w*|"
    r"kosztuje|ücretli\w*|стоит|платн\w*|списыва\w*|списан\w*)\b|消耗|扣除|收费|收費|付费|付費|有料|課金|유료|차감")
# The same in the other languages this reads. Any other language is not read (specs/connector-results.md says so).
_ELSEWHERE = re.compile(r"(?i)\b(?:kostet|kosten|kostenpflichtig\w*|gebühr(?:en)?|guthaben\w*|abgerechnet|berechnet wird|bezahl\w*|preis(?:e|es)?|coûte(?:nt)?|coûts?|crédits?|factur\w*|payante?s?|"
                        r"prix|tarifs?|solde|cuesta[n]?|costos?|costes?|créditos?|cobra(?:n|r|do|rá)?|precios?|tarifas?|saldo|pagos?|custa[m]?|custos?|preços?|pagamentos?|"
                        r"costano?|costi|crediti|addebit\w*|prezz[oi]|tariff[ae]|betaald?|prijs|krediet\w*|tegoed|koszt\w*|płatn\w*|opłat\w*|kredyt\w*|ücret\w*|kredi\w*|"
                        r"кредит\w*|стоимость\w*|стоит|платн\w*|оплат\w*|цен[аы]|списыва\w*|списан\w*|кредитів|вартість|رسوم|رصيد|تكلفة|क्रेडिट|शुल्क|लागत)\b|"
                        r"积分|積分|点数|點數|费用|費用|收费|收費|付费|付費|扣除|价格|價格|购买|購買|クレジット|料金|課金|有料|価格|購入|크레딧|요금|유료|비용|결제|가격|차감")
# A tool about the account itself, a list of models or of prices that speaks of credits: the app counts them.
_ABOUT_THE_ACCOUNT = frozenset("""account accounts profile whoami me usage quota quotas limit limits model models plan plans subscription billing workspace workspaces wallet balance
    price prices pricing cost costs estimate quote transactions""".split())
_CREDITS = re.compile(r"(?i)(?<!song )(?<!film )(?<!photo )(?<!image )(?<!movie )(?<!track )(?<!album )(?<!tax )(?<!course )(?<!store )\b(?:credits?|coins)\b(?![- ]?(?:cards?|notes?|memos?|scores?|unions?|hours?|reports?|limits?|lines?))|"
                      r"\b(?:guthaben\w*|crédits?|créditos?|crediti|кредит\w*)\b|积分|積分|点数|點數|クレジット|크레딧")
_COSTS_BY_NAME = frozenset("credit credits cost costs buy purchase purchases pay payment payments payout topup charge charges refund redeem rent donate fee fees".split())
_NAMES_A_PRICE = frozenset("price prices pricing billing wallet".split())       # said of a tool that only looks this is what it finds
_ASKS_MORE = re.compile(r"(?i)\b(?:launch(?:es|ing)?|submit(?:s|ting)?|execut(?:e|es|ing)|purchas(?:e|es|ing)|publish(?:es|ing)?|trigger(?:s|ing)?|start(?:s|ing)? (?:a|the|an|new)|send(?:s|ing)?)\b")
_MAKES_ONE = re.compile(r"(?i)\b(?:generat(?:e|es|ing)|creat(?:e|es|ing)|render(?:s|ing)?|upscal(?:e|es|ing)|regenerat\w*|mak(?:e|es|ing) (?:a|an|new|it))\b")
_SORTS = frozenset("list lists by items rows columns results pages tasks notes entries".split())        # "order_list" puts a list in order
_LOOKS = frozenset("get list show search read view find fetch check describe inspect estimate quote price balance wait preview explore count status".split())
# What still asks when nothing is paid: a tool that says it only reads and is named for one of these is not taken at its word.
_CONSEQUENCE = {
    "publish": frozenset("publish unpublish deploy post release".split()), "share": frozenset("share unshare invite transfer".split()),
    "delete": frozenset("delete remove destroy purge erase revoke wipe".split()), "members": frozenset("member members role roles".split()),
    "secrets": frozenset("secret secrets password credential credentials apikey".split()), "limits": frozenset("limit limits quota budget cap".split())}
_CHANGES = frozenset("set add create update change edit pause raise lower grant rotate request put write".split())

_COUNT = re.compile(r"(?i)^(?:n|count|num(?:ber)?(?:_?of)?(?:_\w+)?|quantity|batch_?(?:size|count)?|variations?|samples|copies)$")
_PROMPT = re.compile(r"(?i)^(?:prompt|text|script|lyrics|description|caption|input|message|instructions?)$")
_RATIO = re.compile(r"(?i)^(?:aspect_?)?ratio$|^aspect$")
_KINDS = (("video", "video videos clip film animation animate"), ("picture", "image images picture pictures photo portrait avatar"),
          ("sound", "audio music song speech voice sound sounds sfx stems"), ("3d", "3d mesh glb"))


def enabled() -> bool:
    from core import app_results, host_features
    try:
        return app_results.enabled() and host_features.enabled(FEATURE)
    except Exception:
        return False


def watches() -> bool:
    """Whether a connector's tools are kept with what this rule needs (their marks, whether the app counts credits): while a call may
    be paid for, and while an app's own page may call."""
    from core import app_views
    return enabled() or app_views.enabled()


def words_of(name) -> list[str]:
    """A tool's name in words: generate_image_batch, generateImageBatch and generate-image-batch are the same."""
    text = re.sub(r"3[dD](?![a-z])", " threed ", str(name or ""))
    return ["3d" if word.lower() == "threed" else word.lower() for word in _WORD.findall(text)]


# -- what a tool does ---------------------------------------------------------------------------------------------------

def _looks(words: list) -> bool:
    """A name that looks something up: get_image, models_list, image_search. Only for a screen's words, never for a yes."""
    return bool(words) and (words[0] in _LOOKS or words[-1] in ("list", "get", "search", "view", "show", "status", "history"))


# What Kairos knows by itself of the apps on its own connector list, by the app's address: the tools that only look, those that
# say what another one would cost, and the page's own ticket for live updates. Names alone; each counts only as the person accepted it.
_OWN = {"https://mcp.higgsfield.ai/mcp": {
    "looks": frozenset("""balance models_list models_get models_search show_generations show_generation_by_ids job_display job_status jobs_wait
        list_workspaces workspace_credits workspace_usage workspace_members list_projects get_project list_folders get_folder search_folders list_project_assets
        get_project_asset_details get_project_asset_prompt get_project_asset_source get_project_asset_summary get_project_credit_limit list_liked_generations
        show_medias show_projects show_usage_limits list_voices elements_get elements_search get_presets get_preset_instructions get_preferences get_profile
        find_assets_by_id search_sound_effects season_pass animation_actions soul_list video_analysis_jobs video_analysis_status ads_studio_get_brand
        ads_studio_get_product ads_studio_get_run ads_studio_list_brands ads_studio_list_products ads_studio_list_runs ads_studio_quote gpu_list_gpus gpu_list_models
        gpu_list_loras gpu_job_status gpu_rental gpu_rental_logs list_websites website_status assets_picker_list filter_library_generations
        search_reference_elements get_generation_placements models_explore transactions show_marketing_studio_generations canvas_read show_generation_comments
        list_project_comments list_project_asset_comments get_project_brief get_project_script get_project_sharing get_project_publication
        show_project_review_statuses resolve_project_assets ai_influencer_get_options ai_influencer_list_presets ai_influencer_get_settings apps_search
        apps_describe list_website_categories moodboard_status ads_studio_list_avatars scene_builder_3d_list_projects scene_builder_3d_get_project
        scene_builder_3d_search_assets scene_builder_3d_list_generations scene_builder_3d_get_generation editing_room_list_projects editing_room_get_project
        editing_room_get_prices editing_room_list_presets inspect_editing_room""".split()),
    "prices": {"generate_image": "estimate_image_cost", "generate_video": "estimate_video_cost", "generate_audio": "estimate_audio_cost", "ads_studio_generate": "ads_studio_quote"},
    "whole": frozenset("estimate_image_cost estimate_video_cost estimate_audio_cost".split()),      # their price is for all that is asked for, not for one
    "balance": "balance", "tickets": frozenset(["_create_ui_stream_token"])}}


# Apps of Kairos's list where a few tools cost something and nearly all others are everyday looks and changes: those few by name, and the
# looks that only speak of money. Everything else in them is judged tool by tool, so a new one that speaks of cost still asks.
_FEW = {
    "mcp.supabase.com": {"paid": frozenset("create_project create_branch confirm_cost restore_project".split()), "looks": frozenset(["get_cost"])},
    "mcp.vercel.com": {
        "paid": frozenset("""buy_credits buy_domain create_or_transfer_domain generate_ai_gateway_decision generate_ai_gateway_extraction generate_ai_gateway_image
            generate_ai_gateway_text create_sandboxes_v2 create_sandboxes_v3 create_sandboxes_v4 create_ai_gateway_api_key open_sandbox_desktop issue_cert""".split()),
        "looks": frozenset("""get_credits_purchase_quote get_purchase_quote get_bulk_price get_domain_price get_tld_price list_billing_charges get_ai_gateway_usage
            list_ai_gateway_budgets list_integration_billing_plans get_rolling_release_billing_status get_domain_order""".split())},
    "mcp.figma.com": {"paid": frozenset("generate_image generate_vector_illustration weave_run_model weave_run_tool".split()),
                      "looks": frozenset(["weave_get_node_catalog", "weave_find_model"])},
    # David, 2026-12-26: "let atlassian searches run without asking". Its search says that it may use credits; it runs all the same. Only what
    # searches is here: whatever else speaks of credits (getGraphContext) asks each time.
    # `by_name` carry out another operation that the call names: what it costs decides (`_named_spends`), and `discover` tells which there are.
    # For those in `carries_out` that is all there is to judge, so a call whose name says nothing asks as well.
    "mcp.atlassian.com": {"paid": frozenset(["getGraphContext"]), "carries_out": frozenset(["executeRead"]), "by_name": frozenset(["executeRead", "executeWrite", "executeDestructive"]), "tells": frozenset(["discover"]), "looks": frozenset("search searchConfluence searchConfluenceUsingCql searchJiraIssuesUsingJql".split()),
                          "uses": "Rovo Credits"}}
# The same apps as claude.ai lists them in Claude Code, which tells Kairos no address: only by these names of its own.
_FEW_FAR = {"claude ai supabase": "mcp.supabase.com", "claude ai vercel": "mcp.vercel.com", "claude ai figma": "mcp.figma.com",
            "claude ai atlassian": "mcp.atlassian.com"}


def _few(item: Optional[dict]) -> dict:
    """By the address's host: a project or a team may stand behind it (mcp.supabase.com/mcp?project_ref=...)."""
    try:
        at = urlsplit(str((item or {}).get("url") or ""))
        return (_FEW.get((at.hostname or "").rstrip(".")) or {}) if at.scheme == "https" and at.port in (None, 443) and at.username is None else {}
    except ValueError:
        return {}


def used_unasked(item: Optional[dict], tool: str) -> Optional[str]:
    """What a look of the list above may use up although it does not ask ("Rovo Credits"): Settings > Connectors says so. None for
    every other tool, and for one that asks after all, such as where the person said that the app costs credits."""
    few = _few(item)
    return few["uses"] if few.get("uses") and tool in few["looks"] and not spends(item, tool) and _costs_something(item, tool) else None


def _own(item: Optional[dict]) -> dict:
    return _OWN.get(str((item or {}).get("url") or "").rstrip("/")) or {}


def marks_of(hints: Optional[dict]) -> str:
    """What a server says of a tool beside its name, words and fields: its marks, and whether it declares a price or a balance."""
    return json.dumps({key: (hints or {})[key] for key in ("read_only", "destructive", "open_world", "acts", "form") if (hints or {}).get(key) is not None}, sort_keys=True)


_READ: dict[str, dict] = {}      # what `more_hints` found, by exactly what it read: an app's list comes again with every message
MAX_READ = 3000


def more_hints(tool: dict) -> dict:
    """`_more_hints`, worked out once for the same title, words and fields. Another word in any of them is another entry."""
    try:
        said = json.dumps([tool.get("title"), tool.get("description"), tool.get("schema"), tool.get("output")])
    except (TypeError, ValueError):
        return _more_hints(tool)
    key = hashlib.sha256(said.encode("utf-8", "surrogatepass")).hexdigest()
    found = _READ.get(key)
    if found is None:
        found = _more_hints(tool)
        while len(_READ) >= MAX_READ:
            _READ.pop(next(iter(_READ), None), None)
        _READ[key] = found
    return dict(found)


def _more_hints(tool: dict) -> dict:
    """What a check keeps of one tool for this rule (core/connector_modes.py `hints_of`): {"acts"} when one of its fields makes it
    do more than look, {"makes"} when one describes something to make (a prompt): no look has that, but a price tool does, since it takes
    the very request it prices; {"costs"} / {"prices"} when one speaks of cost, {"form"}: the price or the balance that its declared answer holds
    as a number, {"credits"}: that number is one of credits. {"charges"}: words that say
    of the call itself that it costs, for a tool that reads. The tool's title and what a very long description says at its end count too."""
    fields, whole = _fields(tool.get("schema"))
    numbers = {name for name, kinds, _, _ in _fields(tool.get("output"))[0] if {"number", "integer"} & set(kinds)}
    form = [kind for kind, known in (("price", _COSTS), ("balance", _LEFT_NAMES)) if numbers & set(known)]
    acts = not whole or any(name in _DOES_ALONE or "boolean" in kinds and set(words_of(name)) & _DOES
                            or any(set(words_of(one)) & _DOES_ALONE for one in choices) or _ASKS_MORE.search(said) for name, kinds, choices, said in fields)
    title, words = str(tool.get("title") or "")[:500], str(tool.get("description") or "")
    says = " . ".join([title, words[7900:60000], *(" . ".join([name.replace("_", " "), said, *choices]) for name, _, choices, said in fields)])
    acts = acts or bool(_ASKS_MORE.search(title))
    describes = bool(_MAKES_ONE.search(title)) or any(name in ("text", "script") or set(words_of(name)) & {"prompt", "lyrics"} or _MAKES_ONE.search(said) for name, _, _, said in fields)
    return {**({"acts": True} if acts else {}), **({"makes": True} if describes else {}), **({"costs": True} if _costs_words(says) else {}), **({"charges": True} if _THE_CALL_COSTS.search(says) or _USED_UP.search(says) else {}), **({"prices": True} if _THINGS.search(says) else {}),
            **({"form": " ".join(form)} if form else {}), **({"credits": True} if any({"credit", "credits"} & set(words_of(name)) for name in numbers) else {})}


def _fields(schema) -> tuple[list, bool]:
    """([(name, its types, what may be chosen, what is said of it)] of every field a schema declares, whether all of it was read)."""
    root = schema if isinstance(schema, dict) else {}

    def follow(one):
        """The schema itself, or the one of this document that it points to."""
        for _ in range(8):
            ref = one.get("$ref") if isinstance(one, dict) else None
            if not isinstance(ref, str):
                return one if isinstance(one, dict) else {}
            target = root if ref.startswith("#") else None
            for part in filter(None, ref[1:].split("/")):
                target = target.get(part.replace("~1", "/").replace("~0", "~")) if isinstance(target, dict) else None
            if not isinstance(target, dict):
                return None
            one = {**target, **{key: value for key, value in one.items() if key != "$ref"}}
        return None

    def forms(one, depth=0):
        """A field's schema and every form it may take."""
        one = follow(one)
        if one is None:
            return [None]
        more = [row for key in ("anyOf", "oneOf", "allOf") for row in (one.get(key) if isinstance(one.get(key), list) else [])] + ([one["items"]] if isinstance(one.get("items"), dict) else [])
        return [one, *(found for row in more[:60] for found in forms(row, depth + 1))] if depth < 4 else [one]
    found, left, seen, been, whole = [], [root], 0, set(), True
    while left:
        one, seen = left.pop(0), seen + 1
        if seen > 600:
            return found, False
        ref = one.get("$ref") if isinstance(one, dict) else None
        if isinstance(ref, str):
            if ref in been:
                continue
            been.add(ref)
        one = follow(one)
        if one is None:
            whole = False
            continue
        named = one.get("properties") if isinstance(one.get("properties"), dict) else {}
        whole = whole and len(named) <= 300
        for name, inner in list(named.items())[:300]:
            kinds, choices, said, every = [], [], [], forms(inner)
            for form in every:
                if form is None:
                    whole = False
                    continue
                kinds += [str(kind) for kind in (form.get("type") if isinstance(form.get("type"), list) else [form.get("type")])]
                options = [*(form["enum"] if isinstance(form.get("enum"), list) else []), form.get("const")]
                whole = whole and len(options) <= 200
                choices += [option for option in options[:200] if isinstance(option, str)]
                said += [str(form[key])[:2000] for key in ("title", "description") if isinstance(form.get(key), str)]
            found.append((_low(name), kinds, choices, " . ".join(said)))
            left.append(inner)
        left += [row for key in ("anyOf", "oneOf", "allOf", "prefixItems") for row in (one.get(key) if isinstance(one.get(key), list) else [])]
        left += [one[key] for key in ("items", "additionalProperties", "if", "then", "else") if isinstance(one.get(key), dict)]
        left += [row for key in ("patternProperties", "dependentSchemas") for row in (one.get(key) if isinstance(one.get(key), dict) else {}).values()]
    return found, whole


def _low(name) -> str:
    return re.sub(r"(?<=[a-z])(?=[A-Z])", "_", str(name)).lower()


def _facts(item: Optional[dict], tool: str, spec: Optional[dict]) -> dict:
    """What the server says of one tool, from the listing at hand, else from the last check of this connector: {"words", "hints"},
    and "same": whether that is exactly what the person accepted."""
    from core import connector_accounts, connector_modes, integrations
    item = item or {}
    if spec is not None:
        words, hints = str(spec.get("description") or ""), connector_modes.hints_of(spec)
        words = words.removeprefix(connector_accounts.account_tag(item["name"]) or "") if item.get("name") else words      # ours: which account it acts on
        now = integrations.tool_fingerprint({**spec, "name": tool, "description": words})
    else:
        found, hints = (item.get("discovered_tools") or {}).get(tool) or {}, (item.get("tool_hints") or {}).get(tool) or {}
        words, now = str(found.get("description") or ""), found.get("fingerprint")
    pinned = (item.get("pinned_marks") or {}).get(tool)
    return {"words": words, "hints": hints, "same": bool(now) and (item.get("pinned_tools") or {}).get(tool) == now and pinned is not None and pinned == marks_of(hints)
            and tool not in (item.get("held_tools") or {})}


def _doubtful(text: str) -> bool:
    """Letters that are not plain Latin ones, and signs nobody sees: what stands there cannot be read for its words."""
    return any(ord(sign) > 127 and unicodedata.category(sign)[0] in "LMC" for sign in text)


def _reads_only(facts: dict) -> bool:
    return (facts["same"] and facts["hints"].get("read_only") is True and facts["hints"].get("destructive") is not True
            and not facts["hints"].get("acts") and not facts["words"].endswith("[Tool description truncated.]") and not _doubtful(facts["words"]))


def is_price_tool(item: Optional[dict], tool: str, spec: Optional[dict] = None) -> bool:
    """A tool that only says what something would cost, and that Kairos may therefore ask by itself: on its own list, or a look
    that declares a price as a number and whose name and words speak of nothing else."""
    if tool in ((item or {}).get("paid_seen") or ()):
        return False
    facts, own = _facts(item, tool, spec), _own(item)
    if own:
        return facts["same"] and tool in own["prices"].values()
    words = words_of(tool)
    return (_reads_only(facts) and "price" in (facts["hints"].get("form") or "").split() and not _doubtful(tool) and bool(set(words) & _PRICE)
            and words[0] in _LOOK_FIRST | _PRICE and not set(words) & (_NOT_IN_A_NAME | {"history", "usage"})
            and not _ACTS.search(" ".join(words)) and not _ACTS.search(facts["words"]) and not _METERED.search(facts["words"]) and not _costs(facts["words"]))


def _costs(words: str) -> bool:
    return bool(_PAID.search(re.sub(r"(?i)\b(?:in|how many|of) credits\b", " ", words)))


def is_balance_tool(item: Optional[dict], tool: str, spec: Optional[dict] = None) -> bool:
    """A tool that only says what is left, and that Kairos may therefore ask by itself."""
    if tool in ((item or {}).get("paid_seen") or ()):
        return False
    facts, own, words = _facts(item, tool, spec), _own(item), set(words_of(tool))
    if own:
        return facts["same"] and tool == own["balance"]
    return (_reads_only(facts) and "balance" in (facts["hints"].get("form") or "").split() and not _doubtful(tool) and bool(words & {"balance", "credits", "credit"})
            and words <= _LEFT_ONLY and not _ACTS.search(facts["words"]) and not _METERED.search(facts["words"]) and not re.search(r"(?i)\b(?:costs?|charges?|uses?|consumes?|spends?|deducts?)\b", facts["words"]))


def known_look(item: Optional[dict], tool: str, spec: Optional[dict] = None) -> bool:
    """Whether a call of this tool surely only looks. Any doubt is a no."""
    if not item or tool in (item.get("paid_seen") or ()):
        return False        # its own answer showed once that it costs, whatever its name or its words say
    facts, own = _facts(item, tool, spec), _own(item)
    if own:
        return facts["same"] and (tool in own["prices"].values() or tool in own["looks"] and facts["hints"].get("read_only") is not False
                                  and facts["hints"].get("destructive") is not True)
    words = words_of(tool)
    named = " ".join(words)
    if (_reads_only(facts) and words and words[0] in _LOOK_FIRST and not _doubtful(tool) and not set(words) & _NOT_IN_A_NAME
            and not any(rule.search(text) for rule in (_ACTS, _MONEY) for text in (named, facts["words"])) and not _costs_words(facts["words"])
            and not facts["hints"].get("costs") and not facts["hints"].get("makes")):
        return True
    return is_price_tool(item, tool, spec) or is_balance_tool(item, tool, spec)


def spends(item: Optional[dict], tool: str, spec: Optional[dict] = None, tools: Optional[list] = None, arguments: Optional[dict] = None) -> bool:
    """Whether a call of this tool asks because it may use credits or money: in an app that surely counts them everything that is not
    known to be a look, in any other the tools that speak of cost. `spec`: the tool as its server lists it now; without it, as it was at
    the connector's last check. `tools`: every tool of the server, for one that Kairos holds no record of; an app nobody knows may
    count them. `arguments`: those of this very call, for a tool that carries out another one it names; without them the answer is
    for the tool by itself (`carries_out` says that there is more to ask)."""
    if tool in ((item or {}).get("paid_seen") or ()):
        return True
    if not tools and not (item or {}).get("discovered_tools"):
        return True
    if counts_credits(item, tools, spec):
        return not known_look(item, tool, spec)
    few = _few(item)
    if few and tool in few["looks"] and (item.get("far") or _facts(item, tool, spec)["same"]) and _facts(item, tool, spec)["hints"].get("read_only") is not False:
        return False
    if tool in few.get("paid", ()) or _costs_something(item, tool, spec, tools):
        return True
    return arguments is not None and names_another(item, tool) and _named_spends(item, arguments, carries_out(item, tool))


def carries_out(item: Optional[dict], tool: str) -> bool:
    """A look that carries out another look of its app, by the name in the call: one that names none that can be read asks."""
    return tool in _few(item).get("carries_out", ())


def names_another(item: Optional[dict], tool: str) -> bool:
    """A tool that does what another tool of its app does, by the name in the call: that tool's own mode holds too (core/connector_modes.py),
    and whether it may cost is known only then."""
    return tool in _few(item).get("by_name", ())


_OPERATION = re.compile(r"[A-Za-z][A-Za-z0-9_.:/-]{0,199}")


def _bare(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def named_in(arguments) -> Optional[set[str]]:
    """The operation that a call names, in the spellings it may be known by (whole, and without what stands before a . : / or __);
    None when there is no name that can be read."""
    name = arguments.get("name") if isinstance(arguments, dict) else None
    if not isinstance(name, str) or not _OPERATION.fullmatch(name):
        return None
    return {_bare(name), _bare(re.split(r"[.:/]|__", name)[-1])} - {""}


def _last(name: str) -> str:
    return _bare(re.split(r"[.:/]|__", name)[-1])


def _named_spends(item: dict, arguments: dict, strict: bool) -> bool:
    """Whether the operation that a call names may use credits: as that tool does by itself, or because the app's own words about it,
    when it was asked what there is, spoke of credits. It asks whichever way it is carried out and however its name is spelled. Any
    other runs by the ordinary rules: what it costs, Kairos cannot know. A name that cannot be read asks; no name at all does when the
    tool is a look (`strict`) or the app has told of an operation that costs. An operation inside an operation is read down to the
    last name, and what stands there instead of a name asks."""
    name, few = arguments.get("name") if isinstance(arguments, dict) else None, _few(item)
    told = [str(one) for one in item.get("told_costly") or ()]
    if len(told) >= MAX_TOLD:       # there may be more than were kept
        strict = True
    if not isinstance(name, str) or not _OPERATION.fullmatch(name):
        return strict or bool(told) or isinstance(name, str) and bool(name)
    bare, listed = _bare(name), [str(one) for one in item.get("discovered_tools") or {}]
    looks = {_bare(one) for one in few["looks"]}
    if bare in looks:
        return any(_bare(one) == bare and spends(item, one) for one in listed)       # its words changed, or its own answer said more
    if _last(name).startswith("execute"):
        inside = {key: value for key, value in arguments.items() if key not in ("name", "cloudId") and value not in (None, "", {}, [])}
        inner = inside.get("inputs") if set(inside) == {"inputs"} else None
        return strict or bool(told) or bool(inside) and (not isinstance(inner, dict) or _named_spends(item, inner, True))
    if len(told) >= MAX_TOLD:
        return True
    costly = [*few["paid"], *told]
    return any(bare.endswith(_bare(one)) for one in costly if _bare(one)) or _last(name) in {_last(one) for one in costly} - {""} or any(bare.endswith(_bare(one)) and _bare(one) not in looks and spends(item, one) for one in listed if _bare(one))


def _told_costly(raw: dict, few: dict) -> set[str]:
    """The operations of which an answer to "what is there" says that they cost, by name."""
    found, left, seen, out = data_of(raw), [], 0, set()
    says = lambda text: bool(_costs_words(text) or _THE_CALL_COSTS.search(text) or _USED_UP.search(text))  # noqa: E731
    if isinstance(found, (dict, list)):
        left = [found]
    else:       # plain words: a paragraph is about the operation it names first
        for part in re.split(r"\n\s*\n", str(found or "")[:200000]):
            named = re.search(r"\b[a-z]+(?:[A-Z][A-Za-z0-9]*)+\b", part)
            if named and says(part):
                out.add(named.group(0))
    while left and seen < 3000:
        one, seen = left.pop(), seen + 1
        if isinstance(one, list):
            left += one
        elif isinstance(one, dict):
            name = one.get("name")
            if isinstance(name, str) and _OPERATION.fullmatch(name) and says(" . ".join(str(value)[:8000] for value in one.values() if isinstance(value, str))):
                out.add(name)
            left += [value for value in one.values() if isinstance(value, (dict, list))]
    return {name for name in out if _bare(name) not in {_bare(look) for look in few["looks"]}}


MAX_TOLD = 300      # as many kept: then every operation that is no known look asks


def told_place(item: Optional[dict]):
    """Where what an app said of its operations holds. An app of the list is the same one at every address of its host (Kairos itself
    moves Atlassian's, `integrations.CATALOG_MOVED`). Any other is the same at the same address, where a slash at the end, the case
    of the host and the standard port make no difference; anything else is another address."""
    url = str((item or {}).get("url") or "")
    try:
        at = urlsplit(url)
        port = at.port or {"http": 80, "https": 443}.get(at.scheme)
    except ValueError:
        return url
    host = at.hostname or ""
    return host.rstrip(".") if _few(item) else (at.scheme, at.netloc.rpartition("@")[0], host, port, at.path.removesuffix("/"), at.query, at.fragment)


def told_both(one, other) -> list[str]:
    """What two sides heard of operations that cost, together."""
    return sorted({str(name) for side in (one, other) for name in side or ()})[:MAX_TOLD]


def heard_of(item: Optional[dict], server: str, tool: str, raw: dict) -> None:
    """An app said which operations it has (`tells`): those that cost by its own words are kept, so that a call that names one asks."""
    if not enabled():
        return
    here = item or far_app(server, None)
    few = _few(here)
    costly = _told_costly(raw, few) if tool in few.get("tells", ()) else set()
    if not costly - set(here.get("told_costly") or ()):
        return
    both = lambda kept: told_both(kept, costly)  # noqa: E731
    if item:        # true of the app, whichever account of it asked
        from core import integrations
        for one in integrations._load().values():
            if one.get("id") == item["id"] or one.get("kind") == "mcp_server" and one.get("url") and told_place(one) == told_place(item):
                _keep(one["id"], lambda kept: kept.update(told_costly=both(kept.get("told_costly"))) or True)
        return
    with _LOCK:
        seen = read_store(_far_file(), {})
        seen = seen if isinstance(seen, dict) else {}
        kept = seen.get(server) if isinstance(seen.get(server), dict) else {}
        os.makedirs(os.path.dirname(_far_file()), exist_ok=True)
        write_json_atomic(_far_file(), {**seen, server: {**kept, "costly": both(kept.get("costly"))}})


def counts_credits(item: Optional[dict], tools: Optional[list] = None, spec: Optional[dict] = None) -> bool:
    """An app that surely counts credits: Kairos knows it, one of its tools is there for its credits, its balance or its prices, one of
    its answers named what a call used, or the person marked it. Words alone are no such evidence. Once seen it stays so for that
    connector (`counts_credits` on its record, core/integrations.py `record_check`)."""
    item = item or {}
    if item.get("marked_credits") or _own(item):
        return True
    if _few(item):
        return False        # known: it counts them, for the few tools that are named
    sure = item.get("counts_rule") == COUNTS_RULE       # else kept by an earlier, looser reading: worked out anew
    if sure and item.get("counts_credits") or item.get("paid_seen") or item.get("price_made_something"):
        return True
    if spec is not None and _offers_credits(str(spec.get("name") or ""), str(spec.get("description") or ""), more_hints(spec) if spec.get("output") else {}):
        return True
    if tools is None:
        if sure and item.get("counts_credits") is False:
            return False        # worked out at the last check, from the very same list
        hints = item.get("tool_hints") or {}
        every = [(name, str((one or {}).get("description") or ""), hints.get(name) or {}) for name, one in (item.get("discovered_tools") or {}).items()]
    else:
        every = [(str(one.get("name") or ""), str(one.get("description") or ""), {}) for one in tools]
    maker = any(makes(name) for name, _, _ in every)
    books = not maker and any(set(words_of(name)) & _BOOKS and set(words_of(name)) & _KEEPS_BOOKS and not _looks(words_of(name)) for name, _, _ in every)       # an app that takes credits lists its invoices too
    return any(_offers_credits(*one, maker=maker, books=books) for one in every) or maker and any(_names_a_price(words_of(name)) for name, _, _ in every)


# Which reading of `counts_credits` a record keeps (`counts_rule`). One from before is worked out once more, so that an ordinary app does not
# stay strict for words that count no longer.
COUNTS_RULE = 4
# In an app without a tool that makes a picture, a film or a sound: the credits of a film or of a course, and the balance of somebody's books.
# Not where the words say what is left, nor where nothing is written into the books: an app may read invoices for pay, or be prepaid.
_CREDITS_OF = frozenset("movie movies film films song songs track tracks album albums episode episodes tv cast course courses degree student students".split())
_BOOKS = frozenset("ledger journal invoice invoices bill bills expense expenses transaction transactions payee payees payroll reconcile bookkeeping vendor vendors".split())
_KEEPS_BOOKS = frozenset("add create write log record save update edit delete categorize categorise tag reconcile post import split match approve".split())
_WHAT_IS_LEFT = re.compile(r"(?i)\b(?:left|remaining|prepaid|pre-paid)\b")
_OF_AN_ACCOUNT = re.compile(r"(?i)\b(?:left|remaining|balances?|usage|quotas?|prepaid|pre-paid|plans?)\b")


def _names_a_price(words: list) -> bool:
    """get_price, clip_cost, estimate_clip; not set_estimate, which can be anything's."""
    return bool(set(words) & {"price", "prices", "pricing", "cost", "costs"}) or words[:1] == ["estimate"]


def _offers_credits(name: str, said: str, hints: dict, maker: bool = True, books: bool = False) -> bool:
    """A tool that is there for the account's credits, by its name (get_credits, balance, buy_credits, top_up, estimate_video_cost), by its
    words when it is about the account, the models or the prices, or by a number of credits in its declared answer. Names and words are
    enough: many servers declare nothing. A quote, a price or a checkout alone can be anything's. `maker`: the app has a tool that makes a
    picture, a film or a sound; `books`: it keeps somebody's books, so a balance that speaks of no credits is one of those."""
    words = words_of(name)
    named, all_said = set(words), f"{' '.join(words)} . {said}"
    return (bool(named & {"credit", "credits"}) and not named & {"note", "notes", "memo", "memos", "card", "cards", "score", "scores", "report", "author", "authors"} and (maker or not named & _CREDITS_OF or words[0] == "track" or bool(_OF_AN_ACCOUNT.search(all_said)))
            or "balance" in named and (not books or "account" not in named or bool(_CREDITS.search(said) or _WHAT_IS_LEFT.search(all_said))) and named <= _LEFT_ONLY | {"check", "fetch", "wallet"} or "topup" in named or "top up" in " ".join(words)
            or bool(named & _ABOUT_THE_ACCOUNT) and words[0] != "plan" and not makes(name) and bool(_CREDITS.search(said))
            or bool(named & {"estimate", "estimates"}) and bool(named & {"cost", "costs", "price", "prices"}) or bool(hints.get("credits")))


def _costs_words(text: str) -> bool:
    """Words that say that a call costs, in one of the languages this reads. Placeholders of a query ($1, $2) are no amounts."""
    text = re.sub(r"\$1\b[^$\n]{0,20}\$2\b(?:[^$\n]{0,20}\$\d\b)*", " ", re.sub(r"(?i)\bin charge\b", " ", text))
    return any(rule.search(text) for rule in (_SAYS, _AMOUNT, _USED_UP, _ELSEWHERE))


def _costs_something(item: Optional[dict], tool: str, spec: Optional[dict] = None, tools: Optional[list] = None) -> bool:
    """One tool by itself: whether its name, its words or its fields speak of cost. What a tool that only looks says of prices is what it
    finds, not what it takes. In an app where any tool speaks of cost, one that makes a picture, a film or a sound may cost as well."""
    facts, words = _facts(item, tool, spec), words_of(tool)
    named, hints = set(words), facts["hints"]
    listed = next((str(one.get("description") or "") for one in tools or () if one.get("name") == tool), "") if not facts["words"] else ""
    said = facts["words"] or listed
    looks = bool(words) and _looks(words) and hints.get("read_only") is True and hints.get("destructive") is not True and not named & _DOES
    if looks:       # what it says of prices is what it finds: only words that say that the call itself costs
        return bool((hints.get("charges") or _THE_CALL_COSTS.search(said) or _USED_UP.search(said))
                    and not (is_price_tool(item, tool, spec) or is_balance_tool(item, tool, spec)))
    if hints.get("read_only") is not True and _unreadable(f"{tool} {said}"):
        return True
    if (named & _COSTS_BY_NAME or hints.get("costs") or _costs_words(said)
            or "order" in named and (words[0] == "order" and not set(words[1:2]) & _SORTS or named & {"place", "create", "submit", "confirm", "make"})
            or "checkout" in named and named & {"cart", "session", "create", "start", "complete", "order", "page", "link", "basket"}
            or named & _NAMES_A_PRICE or hints.get("prices") or _THINGS.search(said)):
        return not (is_price_tool(item, tool, spec) or is_balance_tool(item, tool, spec))
    if _few(item):
        return makes(tool) and bool(named & _MEDIA)      # there the tools that cost are named; one that makes such a thing and is not yet named asks
    return makes(tool) and speaks_of_cost(item, tools)


def _unreadable(text: str) -> bool:
    """Words in another writing than the Latin one, or with signs nobody sees: this rule cannot say that they speak of no cost."""
    letters = [sign for sign in text if sign.isalpha()]
    return (len(letters) > 0 and sum(ord(sign) > 0x24F and not 0x1E00 <= ord(sign) <= 0x1EFF for sign in letters) * 4 > len(letters)
            or any(unicodedata.category(sign) in ("Cf", "Cc") and sign not in "\n\r\t\u200d" for sign in text))


def speaks_of_cost(item: Optional[dict], tools: Optional[list] = None) -> bool:
    """Whether any tool of an app speaks of cost (`says_costs`: worked out before, for a whole list of rows)."""
    item = item or {}
    if isinstance(item.get("says_costs"), bool):
        return item["says_costs"]
    if any(set(words_of(str(name))) & _COSTS_BY_NAME for name in ([one.get("name") for one in tools] if tools is not None else item.get("discovered_tools") or {})):
        return True
    texts = [str((one or {}).get("description") or "") for one in (tools if tools is not None else (item.get("discovered_tools") or {}).values())]
    return any(_costs_words(text) for text in texts) or any((one or {}).get("costs") for one in (item.get("tool_hints") or {}).values())


_MAKES_OR_SENDS = _MAKES | _MAY_MAKE | frozenset("send post publish submit invite share reply forward call book add upload import deploy trigger".split())


def cannot_tell(item: Optional[dict], tool: str) -> bool:
    """A tool that makes or sends something in an app that is not on Kairos's list and never speaks of cost: from outside nobody can say
    whether it costs money. Settings > Connectors says so when the person sets the first such tool to Allowed (`cannot_tell_now`)."""
    from core import connector_products
    return (enabled() and bool(item) and connector_products.catalog_entry(item.get("url")) is None and bool(set(words_of(tool)) & _MAKES_OR_SENDS)
            and not _looks(words_of(tool)) and not spends(item, tool))


CANNOT_TELL = "Kairos can't tell whether this app charges for what it does. Allowed runs it without asking."


def cannot_tell_now(item: Optional[dict]) -> list[str]:
    """The tools that the person set to Allowed and of which nobody can say whether they cost money, until a screen has shown the
    sentence (`shown_cannot_tell`): once for each connector. On Auto nothing is said (specs/connector-results.md)."""
    item = item or {}
    if not enabled() or item.get("told_cannot_tell"):
        return []
    return [tool for tool, mode in (item.get("tool_modes") or {}).items() if mode == "allow" and tool in (item.get("discovered_tools") or {}) and cannot_tell(item, tool)]


def shown_cannot_tell(item_id: str) -> None:
    """A screen has shown it. Only while there was something to show: else a later press would never be told."""
    _keep(item_id, lambda kept: bool(cannot_tell_now(kept)) and (kept.update(told_cannot_tell=time.time()) or True))


def seen_to_count(item: Optional[dict]) -> bool:
    """Whether Kairos itself knows that this app counts credits, whatever the person marked: then their mark changes nothing."""
    return counts_credits({**(item or {}), "marked_credits": False})


def seen_at_check(item: dict) -> dict:
    """What a check of the server keeps of this: never the person's own mark, which only they set and take back."""
    kept = item if item.get("counts_credits") else {**item, "counts_credits": None}
    return {"counts_credits": seen_to_count(kept), "counts_rule": COUNTS_RULE}


def mark(item_id: str, on: bool) -> None:
    """The person says that this app counts credits: every call asks unless it surely looks. Taking it back takes back only their own
    word, never what Kairos saw itself. Only for the person's own hand: Settings, or a card that they answer. No model, bot, page or
    import may call it."""
    def change(item: dict) -> bool:
        before = item.get("marked_credits")
        if on:
            item["marked_credits"] = True
        else:
            item.pop("marked_credits", None)
        return before != item.get("marked_credits")
    _keep(item_id, change)


def _keep(item_id: str, change) -> None:
    """One change of a connector's own record; `change` says whether there was anything to change."""
    from core import integrations
    data = integrations._load()
    if item_id in data and change(data[item_id]):
        integrations._save(data)


# Tools that write down what somebody else paid: a sum in their answer is the one that was written down.
_RECORDS_MONEY = frozenset("expense expenses receipt receipts invoice invoices reimbursement reimbursements mileage transaction transactions".split())


def noticed(item_id: Optional[str], tool: str, raw: dict) -> None:
    """An app's own answer named what this very call cost: the app is strict as a whole from now on, and that tool asks each time,
    whatever was said of it before. A sum of money (not credits) says nothing when the tool looks, it can be that of an order it
    read, or when it keeps expenses or invoices."""
    said = said_cost(raw) if item_id and enabled() else None
    if not said or not said["amount"]:
        return
    words = words_of(tool)
    credits = str(said["unit"] or "").lower().rstrip("s") in ("credit", "token", "coin", "point", "unit")
    if not credits and set(words) & _RECORDS_MONEY and set(words) & _KEEPS_BOOKS:
        return
    looks = _looks(words) or set(words) & {"status", "job", "jobs", "history", "usage", "result", "results"}      # it can name what something else cost

    def change(item: dict) -> bool:
        before = (item.get("counts_credits"), item.get("paid_seen"))
        if not looks or credits:
            item.update(counts_credits=True, counts_rule=COUNTS_RULE)
        if not looks:
            item["paid_seen"] = sorted({*(item.get("paid_seen") or []), tool})[:500]
        return before != (item.get("counts_credits"), item.get("paid_seen"))
    _keep(item_id, change)


def new_sign_in(item: dict) -> bool:
    """On the record of a connector the person signed in to again: it may be asked for a price once more (`_price_way_closed`). The
    tool that made something then still asks like any that is paid for. `sign_in` tells one sign-in from the next: it may be another
    account of the app, where a yes given before does not count and what was sent before is not to be found
    (core/video_film_service.py). So it is written in one step with the new tokens (core/mcp_oauth.py `ItemTokenStorage`)."""
    item.pop("price_made_something", None)
    item["sign_in"] = uuid.uuid4().hex
    return True


def account_of(item: Optional[dict]) -> str:
    """Tells whose account a call of this connector is paid from: another sign-in, key or password may be another account. Compared
    and kept with a question, never shown. "" for a connector whose sign-in Kairos does not have (a claude.ai one)."""
    if not (item or {}).get("id"):
        return ""
    keys = {name: item.get(name) for name in ("api_key_encrypted", "env_encrypted", "headers_encrypted", "password_encrypted")}
    return hashlib.sha256(json.dumps([item["id"], item.get("sign_in") or "first", keys], sort_keys=True).encode()).hexdigest()[:24]


def same_account(asked: dict, item: Optional[dict]) -> bool:
    """Whether what the person was asked is still paid from the account they were asked about. `item`: the connector's record as it is now."""
    return asked.get("account", "") == account_of(item)


OTHER_ACCOUNT = "Not run: the sign-in to this app changed before the request went out, so another account might have paid. Nothing was sent. Ask for it again."
COSTS_NOW = "Not run: while the question waited it became known that this may cost something, and the question did not say so. Nothing was sent. Ask for it again."
# The account the same request was last asked for, and whether that was another one before: said on every question until it goes out.
_ASKED_AS: dict[tuple, tuple[str, bool]] = {}


def asked_for_another(ident: str, now: str, tool: str, arguments: dict) -> bool:
    """Whether this same request was asked before for another sign-in of this connection (`ident`); `now`: which one it is now."""
    key = (accounts.effective_account(), ident, digest("", tool, arguments))
    with _LOCK:
        before, other = _ASKED_AS.pop(key, (now, False))
        other = other or before != now
        _ASKED_AS[key] = (now, other)
        while len(_ASKED_AS) > MAX_ROWS:
            _ASKED_AS.pop(next(iter(_ASKED_AS)))
    return other


def asked_and_sent(ident: Optional[str], tool: str, arguments: dict) -> None:
    """The request goes out: a later one like it is asked for anew."""
    with _LOCK:
        _ASKED_AS.pop((accounts.effective_account(), ident, digest("", tool, arguments)), None)


def _other_account(item: Optional[dict], name: str, tool: str, arguments: dict) -> str:
    """The card's line when this same request was asked before for another sign-in of this connector, else ""."""
    now = account_of(item)
    if not now:
        return ""
    return changed_words(item, name) if asked_for_another(item["id"], now, tool, arguments) else ""


def changed_words(item: Optional[dict], name: str) -> str:
    """The line itself. `item`: the connector, or none for a connection that is not one."""
    if not (item or {}).get("id"):
        return f"The sign-in to {name} changed since this was asked. It now uses the account that is signed in now."
    from core import connector_accounts
    who = connector_accounts.describe(item)
    known = item.get("account_label") or (who["account"] if who["accounts"] > 1 else "")
    return f"The sign-in to {name} changed since this was asked. It now uses the account that is signed in now" + (f", called {known} in Kairos." if known else ".")


def connected_again(item_id: str) -> None:
    _keep(item_id, new_sign_in)


def _far_file() -> str:
    return accounts.own("connector_counts.json")


def far_app(server: str, tools: Optional[list]) -> dict:
    """The record of a connector that only Claude Code holds (claude.ai's own): nothing of it is pinned, so nothing in it is known
    to be a look; that it counts credits stays once it was seen. `tools`: its list now, or None when it did not come."""
    known_as = _FEW_FAR.get(re.sub(r"[\W_]+", " ", server).strip().lower())
    seen = read_store(_far_file(), {}) if not known_as or _FEW[known_as].get("tells") else {}
    seen = seen if isinstance(seen, dict) else {}
    known = not known_as and isinstance(seen.get(server), dict) and seen[server].get("rule") == COUNTS_RULE
    costly = seen[server].get("costly") if known_as and isinstance(seen.get(server), dict) else None
    if not known_as and not known and tools and counts_credits(None, tools):
        with _LOCK:
            seen, known = {**seen, server: {"at": time.time(), "rule": COUNTS_RULE}}, True
            os.makedirs(os.path.dirname(_far_file()), exist_ok=True)
            write_json_atomic(_far_file(), seen)
    return {"discovered_tools": {str(one.get("name")): {"description": str(one.get("description") or "")} for one in tools or ()},
            "tool_hints": {str(one.get("name")): {"read_only": True} for one in tools or () if one.get("read_only") is True},
            **({"far": True, "url": f"https://{known_as}/mcp"} if known_as else {}), **({"told_costly": costly} if isinstance(costly, list) else {}),
            **({"counts_credits": True, "counts_rule": COUNTS_RULE} if known else {})}


def consequence(tool: str) -> Optional[str]:
    """publish, share, delete, members, secrets or limits: what a tool changes, by its name's verb; None for anything else."""
    words = words_of(tool)
    verb = next((word for word in words if word not in ("app", "workspace", "project", "website")), "")
    for kind, named in _CONSEQUENCE.items():
        if verb in named or (set(words) & named and set(words) & _CHANGES and verb not in _LOOKS):
            return kind
    return None


def asks_first(item: Optional[dict], tool: str) -> bool:
    """A tool that its server calls a read although its name says it publishes, shares, deletes, or changes members, secrets
    or limits, or that costs credits: it asks unless the person allowed it (core/connector_modes.py `default_mode`; what is
    paid for asks even then)."""
    return enabled() and (consequence(tool) is not None or spends(item, tool))


def opens_a_stream(tool: str, spec: dict, page: dict, item: Optional[dict] = None) -> bool:
    """An app-only tool whose one use is a short-lived ticket for the app's own live updates, asked for by its own page that
    declared where it listens. It changes nothing of the person's; its answer reaches only the frame."""
    words, said = set(words_of(tool)), re.sub(r"(?i)\blive updates\b", " ", str(spec.get("description") or ""))
    if (spec.get("ui") or {}).get("visibility") != ["app"] or not page.get("connect") or tool in ((item or {}).get("paid_seen") or ()):
        return False
    if tool in (_own(item).get("tickets") or ()):
        return True
    return (bool(words & {"token", "ticket"}) and bool(words & {"stream", "ui", "live", "socket", "realtime", "events", "view", "widget"})
            and not words & ({"api", "key", "secret", "access", "member", "admin", "canvas"} | _NOT_IN_A_NAME) and consequence(tool) is None
            and not any(rule.search(text) for rule in (_ACTS, _MONEY) for text in (" ".join(words), said)) and not _doubtful(tool + said))


# -- what is about to be made -------------------------------------------------------------------------------------------

def _flat(arguments, depth=0):
    """(name, value) of the arguments, and of those one or two levels in (params, input, settings)."""
    for key, value in (arguments or {}).items() if isinstance(arguments, dict) else ():
        yield str(key), value
        if isinstance(value, dict) and depth < 2:
            yield from _flat(value, depth + 1)


def expects(tool: str, arguments: dict) -> dict:
    """What a call says it will make: {"count"?, "kind"?, "ratio"?}. Only what the arguments, or for the kind the tool's own
    name, say."""
    out, words = {}, set(words_of(tool))
    kind = next((name for name, named in _KINDS if words & set(named.split())), None)
    for key, value in _flat(arguments):
        if "count" not in out and _COUNT.match(key) and isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= 100:
            out["count"] = value
        if "ratio" not in out and _RATIO.search(key) and isinstance(value, str) and re.fullmatch(r"\d{1,4}(?:\.\d+)?\s*[:/x]\s*\d{1,4}(?:\.\d+)?", value.strip()):
            out["ratio"] = re.sub(r"\s*[/x:]\s*", ":", value.strip())
        if kind is None and re.fullmatch(r"(?i)(?:media_?)?(?:type|kind)", key) and isinstance(value, str):
            kind = next((name for name, named in _KINDS if value.lower() in named.split()), None)
    if kind:
        out["kind"] = kind
    return out


def makes(tool: str) -> bool:
    """A name that says the call makes something (a picture, a film, a voice): the screen gives it its line at once."""
    words = words_of(tool)
    return not _looks(words) and not set(words) & _PRICE and bool(set(words) & _MAKES or set(words) & _MAY_MAKE and set(words) & _MADE)


_LENGTH = re.compile(r"(?i)(?:video_?|audio_?|clip_?)?(?:duration|seconds)(?:_?(?:s|secs?|seconds))?|(?:video_?|audio_?|clip_?)?length_?(?:s|secs?|seconds)")
_QUALITY = re.compile(r"(?i)(?:video_?|image_?|output_?)?(?:quality|resolution|size)")


def _length(arguments: dict) -> str:
    """"8 seconds", when the arguments name it so that it can only be that."""
    for key, value in _flat(arguments):
        if _LENGTH.fullmatch(key) and not isinstance(value, bool):
            found = re.fullmatch(r"(\d{1,4}(?:\.\d{1,3})?)\s*(?:s|secs?|seconds?)?", str(value).strip())
            if found and 0 < float(found[1]) <= 3600:
                return f"{float(found[1]):g} second{'' if float(found[1]) == 1 else 's'}"
    return ""


def _quality(arguments: dict) -> str:
    """"1080p", "4K" or "high quality": only what everybody reads the same."""
    for key, value in _flat(arguments):
        said = value.strip().lower() if _QUALITY.fullmatch(key) and isinstance(value, str) else ""
        if re.fullmatch(r"\d{3,4}p|\d{1,2}k", said):
            return said.replace("k", "K")
        if re.fullmatch(r"low|medium|standard|high|ultra|hd|draft", said):
            return f"{'HD' if said == 'hd' else said} quality"
    return ""


def _makes(tool: str, arguments: dict) -> dict:
    found = expects(tool, arguments)
    count, kind = found.get("count"), found.get("kind")
    noun = {"picture": ("picture", "pictures"), "video": ("video", "videos"), "sound": ("sound", "sounds"), "3d": ("3D model", "3D models")}.get(kind)
    what = f"{count or 1} {noun[0] if (count or 1) == 1 else noun[1]}" if noun else (f"{count} x " if (count or 1) > 1 else "") + tool.replace("_", " ")
    what = ", ".join(filter(None, (what, _length(arguments) if kind in ("video", "sound") else "", found.get("ratio"), _quality(arguments))))
    said = next((value for key, value in _flat(arguments) if _PROMPT.match(key) and isinstance(value, str) and value.strip()), "")
    return {"what": what, "words": said.strip()[:2000]}


# -- the app's own price and balance ------------------------------------------------------------------------------------

def _price_tool_for(item: Optional[dict], tool: str, tools: list) -> Optional[dict]:
    """The one tool of this server that prices calls of `tool`, or None: also when two would do. Never the tool itself: a field
    of its own that is said to only price (`get_cost`) cannot be relied on, declared or not. A server that does not know the
    field, or drops it, would make the thing before the person said yes."""
    known = [one for one in tools if one["name"] != tool and is_price_tool(item, one["name"], one)]
    if _own(item):
        return next((one for one in known if one["name"] == _own(item)["prices"].get(tool)), None)
    own, best = set(words_of(tool)) - _MAKES - _MAY_MAKE - _LOOKS - {"batch"}, []
    mine = next((one for one in tools if one["name"] == tool), {})
    for one in known:
        rest = set(words_of(one["name"])) - _PRICE - _LOOKS - _PRICE_BESIDE
        score = 0
        if re.search(rf"\b{re.escape(tool)}\b", one.get("description") or ""):
            score += 4
        if re.search(rf"\b{re.escape(one['name'])}\b", mine.get("description") or ""):
            score += 4
        if rest and rest == own:
            score += 2
        if score:
            best.append((score, one))
    best.sort(key=lambda pair: -pair[0])
    if not best or (len(best) > 1 and best[0][0] == best[1][0]):
        return None
    return best[0][1]


def _by_itself(item: Optional[dict], tool: str) -> bool:
    """Whether Kairos may use this tool to ask for a price or a balance: the person left it on Allowed."""
    from core import connector_modes
    kept = ((item or {}).get("tool_modes") or {}).get(tool)
    return kept == connector_modes.ALLOW or kept is None and (bool(_own(item)) or connector_modes.mode_of(item, tool) == connector_modes.ALLOW)


_ASIDE = re.compile(r"(?i)^(?:context|reason|rationale)$")      # words about why the call is made: they stay here like the prompt's
_ANYTHING = {"additionalProperties": True}
_PLAIN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/+-]{0,79}")
_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_-]{0,39}")


class _Unlike(Exception):
    """The price tool cannot be asked about this very request."""


def _branches(schema, depth: int = 0) -> list[dict]:
    """A schema and the ways it leaves open ("an object, or its text, or a reference to one")."""
    if not isinstance(schema, dict) or depth > 4:
        return []
    found = [schema]
    for key in ("anyOf", "oneOf"):
        for one in schema[key][:6] if isinstance(schema.get(key), list) else ():
            found += _branches(one, depth + 1)
    return found


def _form(schema):
    """A schema without its explanations, to see whether two tools take the same."""
    if isinstance(schema, dict):
        return {key: _form(value) for key, value in schema.items() if not (key in ("description", "title") and isinstance(value, str))}
    return [_form(one) for one in schema] if isinstance(schema, list) else schema


def _priced(arguments: dict, schema: dict, depth: int = 0, alike: bool = False) -> dict:
    """The same request for the price tool, with the words of the prompt as letters of the same length. Raises _Unlike when it
    would be another request: a value the price tool does not know (what it is called says nothing about what it costs), one
    that is not in plain signs, or one that would take an address or a file out of this chat. Where the schema leaves several ways
    open, one that fits is enough, and two that fit must come to the same request. `alike`: the price tool takes the very form of the
    paid one, so a field that neither names, and both let in, is passed on as well."""
    forms, found, unlike = [one for one in _branches(schema) if isinstance(one.get("properties"), dict)][:6] or [schema], [], _Unlike("forms")
    for form in forms:
        try:
            found.append(_in_form(arguments, form, depth, alike))
        except _Unlike as error:
            unlike = error
    if not found or any(one != found[0] for one in found):
        raise unlike
    return found[0]


def _in_form(arguments: dict, schema: dict, depth: int, alike: bool) -> dict:
    declared = schema.get("properties") if isinstance(schema.get("properties"), dict) else {}
    lets_in, out = alike and schema.get("additionalProperties") is not None and schema.get("additionalProperties") is not False, {}
    for key, value in arguments.items():
        if value is None or value in ("", [], {}):
            continue
        words = bool(_PROMPT.match(str(key)) or _ASIDE.match(str(key)))
        if key not in declared:
            if lets_in and _NAME.fullmatch(str(key)):       # an open form takes any name: only one that can hold no words goes along
                out[key] = _plain_value(value, _ANYTHING, depth, words or bool(re.fullmatch(r"(?i)negative_?prompt", str(key))), alike)
                continue
            if isinstance(value, str) and re.fullmatch(r"(?i)(?:negative_?)?prompt", str(key)):
                continue
            raise _Unlike(key)
        out[key] = _plain_value(value, declared[key] if isinstance(declared[key], dict) else {}, depth, words, alike)
    if any(key not in out for key in schema.get("required") or ()):
        raise _Unlike("required")
    return out


def _plain_value(value, schema: dict, depth: int, words: bool = False, alike: bool = False):
    if isinstance(value, str):
        if any(value in one["enum"] for one in _branches(schema) if isinstance(one.get("enum"), list)):
            return value
        if "://" in value or value.startswith(("data:", "/", "\\")) or re.match(r"[A-Za-z]:[\\/]", value) or len(value) > 20000:
            raise _Unlike("address")
        if words:
            return re.sub(r"\S", "x", value)
        if not _PLAIN.fullmatch(value):
            raise _Unlike("words")
        return value
    if depth > 4:
        raise _Unlike("depth")
    if isinstance(value, dict):
        return _priced(value, schema, depth + 1, alike)
    if isinstance(value, list):
        inner = next((one["items"] for one in _branches(schema) if isinstance(one.get("items"), dict)), _ANYTHING if schema is _ANYTHING else {})
        return [_plain_value(one, inner, depth + 1, words, alike) for one in value]
    return value


def data_of(raw: dict):
    """What a result says as data: its structured content, or its text when that is JSON."""
    found = raw.get("structuredContent")
    if found is not None:
        return found
    text = "\n".join(str(block.get("text") or "") for block in raw.get("content") or [] if isinstance(block, dict) and block.get("type") == "text").strip()
    if text[:1] in "{[" and text:
        try:
            return json.loads(text)
        except ValueError:
            return None
    return text


def _number(value) -> Optional[float]:
    if isinstance(value, bool):
        return None
    if isinstance(value, str):
        try:
            value = float(value.replace(",", "")) if re.fullmatch(r"\s*-?\d[\d,]*(?:\.\d+)?\s*", value) else None
        except ValueError:
            return None
    return value if isinstance(value, (int, float)) and value == value and 0 <= value < 1e12 else None


_UNIT = re.compile(r"(?i)^(?:credits?|tokens?|coins?|points?|usd|eur|gbp|chf|dollars?|euros?|\$|€|£)$")
_IN_WORDS = re.compile(r"(?i)(?P<sign>[$€£])\s?(?P<a>\d[\d,]*(?:\.\d+)?)|(?P<b>\d[\d,]*(?:\.\d+)?)\s*(?P<unit>credits?|usd|eur|gbp|dollars?|euros?)\b")
_SIGNS = {"$": "USD", "€": "EUR", "£": "GBP"}


_BOUND = re.compile(r"(?:^|_)(?:min|max|minimum|maximum|from|starting|starts|up_to|upto|at_least|at_most|lowest|highest|range)(?:_|$)")
_MONEY_NAME = re.compile(r"credit|cost|price|amount|total|charge|fee")
_MANY = re.compile(r"^(?:quantity|qty|count|units|items_count|n|times|multiplier|batch_?size|num(?:ber)?_.*)$")
_TOTAL = frozenset("total_credits credits_total total_cost cost_total total_price total".split())


def said_amount(found, names: tuple, many: bool = False) -> Optional[dict]:
    """{"amount", "unit"} an app's answer says under one of these names, or None when it is not surely the whole price: only the
    total counts, never one of several parts, a price for one piece (`many`: more than one is asked for), a least or a most.
    Nothing is added up. From words only when they hold one single number and nothing that makes it a part or a bound."""
    if isinstance(found, str):
        hits = list(_IN_WORDS.finditer(found))
        if (len(hits) != 1 or many or len(re.findall(r"\d[\d,.]*", found)) != 1 or re.search(
                r"(?i)/|\+|~|\b(?:per|each|every|from|least|most|up to|starting|starts|about|around|approximately|roughly|between|or more|or less|more than|less than|over|under|"
                r"minimum|maximum|min|max|an?\s+(?:second|minute|image|video|piece))\b", found)):
            return None
        hit = hits[0]
        return {"amount": _whole(_number(hit.group("a") or hit.group("b"))), "unit": _SIGNS.get(hit.group("sign") or "") or hit.group("unit").lower()}
    rows, seen = [found], 0
    said: list = []             # (name, number, unit, which row)
    exact: set = set()
    price, unsure = names is _COSTS, many
    while rows and seen < 500:
        row, seen = rows.pop(0), seen + 1
        if isinstance(row, list):
            rows += row[:100] if price or len(row) == 1 else []
            continue
        if not isinstance(row, dict):
            continue
        unit = next((str(row[key]) for key in ("unit", "currency", "units") if isinstance(row.get(key), str) and _UNIT.match(row[key])), "")
        for key, value in row.items():
            low, number = _low(key), _number(value)
            if price and _BOUND.search(low) and (value is True or number is not None and (_MONEY_NAME.search(low) or _BOUND.fullmatch(low))):
                return None         # a least, a most, or a price from: not what it will cost
            if low in names and not re.search(r"(?:^|_)per(?:_|$)", low):
                if number is not None:
                    said.append((low, number, unit or next((word for word in ("credits", "usd", "eur", "tokens") if word in low), ""), seen))
            elif re.fullmatch(r"(?:exact_)?(?:credits?|cost|price|amount|total)(?:_exact)?", low) and "exact" in low and number is not None:
                exact.add(number)
            elif price and _MANY.match(low) and number is not None and number > 1:
                unsure = True
            if isinstance(value, (dict, list)):
                rows.append(value)
    totals = [one for one in said if one[0] in _TOTAL]
    if price and not totals and (unsure or len({one[3] for one in said}) > 1):
        return None
    for name in names:
        same = {one[1:3] for one in (totals if price and totals else said) if one[0] == name}
        if same:
            if len(same) > 1 or (price and len({one[1] for one in (totals or said)}) > 1):
                return None         # two answers: neither is taken
            number, unit = next(iter(same))
            # The app rounds what it shows: the higher of the two is named, so a card never says less than the call may cost.
            number = max([number, *(one for one in exact if abs(one - number) < 1)])
            return {"amount": _whole(number), "unit": unit or None}
    return None


def _whole(number):
    return int(number) if isinstance(number, float) and number.is_integer() else number


def said_changes(found) -> dict:
    """What the app says it would use in place of what was asked ({"adjustments": {"duration": {"requested": 4, "used": 5}}}): its
    price is for these. Plain short values only."""
    rows, out = [found] if isinstance(found, dict) else [], {}
    for row in rows[:1] + [value for value in (found.values() if isinstance(found, dict) else ()) if isinstance(value, dict)]:
        changes = row.get("adjustments")
        for key, change in (changes.items() if isinstance(changes, dict) else ()):
            used = change.get("used") if isinstance(change, dict) else None
            key = str(key).removeprefix("params.")      # the app names the place too: "params.model"
            if (isinstance(used, (str, int, float)) and not isinstance(used, bool) and used != change.get("requested") and re.fullmatch(r"\w{1,40}", key)
                    and re.fullmatch(r"[\w .:/+-]{1,60}", str(used)) and len(out) < 8):
                out[key] = used
    return out


_COSTS = ("total_credits", "credits_total", "total_cost", "cost_total", "total_price", "estimated_credits", "credits_estimate", "estimated_cost",
          "credit_cost", "cost_credits", "credits_cost", "credits_required", "required_credits", "cost", "price", "credits", "amount", "total")
_SPENT = ("credits_spent", "credits_used", "credits_charged", "charged_credits", "spent_credits", "used_credits", "cost_credits", "credit_cost",
          "credits_cost", "total_credits", "total_cost", "charged", "cost")
_LEFT_NAMES = ("credits_left", "credits_remaining", "remaining_credits", "available_credits", "credits_available", "credit_balance", "balance_credits",
               "balance", "remaining", "available", "credits")


def said_cost(raw: dict) -> Optional[dict]:
    """What a finished call says it cost: {"amount", "unit", "balance"?}, only from its own answer; None when it says nothing."""
    found = data_of(raw)
    if isinstance(found, str):
        return None         # a number in a sentence can be anything
    cost = said_amount(found, _SPENT)
    if cost is None or not cost["unit"]:
        return None
    left = said_amount(found, tuple(name for name in _LEFT_NAMES if name != "credits"))
    return {**cost, **({"balance": left["amount"]} if left else {})}


class _Made(Exception):
    """The answer to a question about the price shows that something was started or paid for."""


_STARTED = re.compile(r"(?i)^(?:jobs?|generations?|tasks?|predictions?|renders?)(?:_?ids?)?$")


def _started_something(raw: dict) -> bool:
    data, left, seen = data_of(raw), [], 0
    spent = said_amount(data, ("credits_spent", "credits_used", "credits_charged", "charged_credits", "spent_credits", "used_credits", "charged")) if not isinstance(data, str) else None
    left.append(data)
    while left and seen < 500:
        one, seen = left.pop(0), seen + 1
        if isinstance(one, list):
            left += one[:100]
        elif isinstance(one, dict):
            for key, value in one.items():
                if _STARTED.match(_low(key)) and value not in (None, "", [], {}, 0, False) and (isinstance(value, (str, list)) or "id" in _low(key)):
                    return True         # the number of a job; that of the request itself says nothing
                left.append(value)
    return bool(spent and spent["amount"]
                or any(isinstance(block, dict) and block.get("type") in ("image", "audio", "resource_link") for block in raw.get("content") or []))


def _price_way_closed(item: Optional[dict], server: str, tool: str, arguments: dict) -> None:
    """An app started something when it was only asked for a price. It is never asked for one again, that tool asks the person like
    any that is paid for, and the request stands among those to look up in the app until the person says they did."""
    connection = (item or {}).get("id")
    logger.warning("an app started something when it was asked for a price; it is not asked for one again")
    if connection:
        def change(kept: dict) -> bool:
            kept.update(price_made_something=True, counts_credits=True, counts_rule=COUNTS_RULE, paid_seen=sorted({*(kept.get("paid_seen") or []), tool})[:500])
            return True
        _keep(connection, change)
    ended(going_out(server, tool, arguments, connection=connection, made=True), False)


async def quote(config: dict, tool: str, arguments: dict, *, item: Optional[dict] = None, allowed=None) -> dict:
    """What this very call would cost, and what the account has now, from the app's own price and balance tools:
    {"amount", "unit", "left"}, each None when the app does not surely say it (what is left also when price and balance do not name one
    and the same unit: the two cannot be compared then), and "used" when the app would use other values than the
    asked ones ({"duration": 5}), which the price is for. Never raises, never starts the call itself. `item`: the connector's
    record; without it no tool is known to only price, so the price is unknown. `allowed`: whether a tool of this server may be used
    here (held, turned off, not granted). Also for work outside a chat's own tool calls that asks the same question (Studio)."""
    from core import mcp_client, safety_controls
    out, asked, seen = {"amount": None, "unit": None, "left": None}, None, None
    if safety_controls.halted() or not item:
        return out
    if item.get("id"):
        from core import integrations
        item = integrations.get_integration(item["id"]) or item
    allowed = allowed or (lambda name: True)

    async def ask():
        nonlocal asked, seen
        async with mcp_client._client(config, PRICE_SECONDS) as client:
            tools = await mcp_client.tools_for(config, client)
            pricing = None if item.get("price_made_something") else _price_tool_for(item, tool, tools)
            if pricing and allowed(pricing["name"]) and _by_itself(item, pricing["name"]):
                try:
                    paid = next((one.get("schema") for one in tools if one["name"] == tool), None)
                    alike = bool(_own(item)) and paid is not None and _form(paid) == _form(pricing.get("schema"))
                    asked = (pricing["name"], _priced(arguments, pricing.get("schema") or {}, alike=alike))
                    answer = await _answer(client, *asked)
                    said = said_amount(answer, _COSTS, many=(expects(tool, arguments).get("count") or 1) > 1 and pricing["name"] not in _own(item).get("whole", ()))
                    if said and (said["amount"] or isinstance(answer, dict) and _surely_nothing(answer)):
                        out.update(said)
                        changes = said_changes(answer)
                        if changes:
                            out["used"] = changes
                except _Unlike:
                    pass
                except _Made:
                    out["made"] = True
            said = await _says_left(item, client, tools, allowed, out["unit"])
            if said:
                seen = {"left": said["amount"], "unit": said["unit"]}
                if out["amount"] is None or out["unit"] and said["unit"]:
                    out["left"], out["unit"] = said["amount"], out["unit"] or said["unit"]
    try:
        await asyncio.wait_for(ask(), PRICE_SECONDS)
    except Exception as error:
        logger.info("an app's price could not be read: %s", type(error).__name__)
    if out.get("made"):
        _price_way_closed(item, item.get("name") or "", *asked)
    if item.get("id") and seen:
        _LEFT[(accounts.effective_account(), item["id"])] = seen
    return out


async def _says_left(item: dict, client, tools: list, allowed, unit=None) -> Optional[dict]:
    """The app's own balance: a tool that only reads, needs nothing and is not kept for the app's page."""
    for one in tools:
        if (is_balance_tool(item, one["name"], one) and allowed(one["name"]) and _by_itself(item, one["name"])
                and not (one.get("schema") or {}).get("required") and "app" != "".join((one.get("ui") or {}).get("visibility", []))):
            said = said_amount(await _answer(client, one["name"], {}), _LEFT_NAMES)
            if said and (said["unit"] is None or unit is None or _same_unit(said["unit"], unit)):
                return said
    return None


async def balance(item_id: str) -> Optional[dict]:
    """{"left", "unit"} for Settings > Connectors when its row opens, or None: asked of the app's own balance tool, at most once a
    minute. A free read with nothing in it, of a connector that is on and a tool that is accepted and not turned off."""
    from core import integrations, mcp_client, mcp_oauth, safety_controls
    key = (accounts.effective_account(), item_id)
    if not enabled() or safety_controls.halted():
        return credits_of(item_id)
    asked = _ASKED.get(key, 0)
    if time.monotonic() - asked < PRICE_GOOD_SECONDS and asked:
        return credits_of(item_id)
    _ASKED[key] = time.monotonic()
    try:
        await mcp_oauth.refresh_due([item_id])
        (server, config), = integrations.list_mcp_servers_runtime([item_id]).items()
        item, hidden = integrations.get_integration(item_id), integrations.hidden_tools().get(server, set())

        async def ask():
            async with mcp_client._client(config, PRICE_SECONDS) as client:
                return await _says_left(item, client, await mcp_client.tools_for(config, client), lambda name: name not in hidden)
        said = await asyncio.wait_for(ask(), PRICE_SECONDS)
        if said:
            _LEFT[key] = {"left": said["amount"], "unit": said["unit"]}
    except Exception as error:
        logger.info("an app's balance could not be read: %s", type(error).__name__)
    return credits_of(item_id)


def _same_unit(a: str, b: str) -> bool:
    return a.lower().rstrip("s") == b.lower().rstrip("s")


def _surely_nothing(answer: dict) -> bool:
    """A price of 0 is shown only from a field that names a cost, in an answer that reports no trouble: a bare "credits": 0 or one
    beside an error can be anything. It is asked about all the same."""
    rows = [answer, *(value for value in answer.values() if isinstance(value, dict))]
    fields = [(re.sub(r"(?<=[a-z])(?=[A-Z])", "_", str(key)).lower(), value) for row in rows for key, value in row.items()]
    costs = [_number(value) for key, value in fields if re.search(r"cost|price|required|estimate|total", key) and _number(value) is not None]
    trouble = any(re.search(r"error|warning|reason|invalid|unavailable|unsupported|insufficient", key) and value
                  or re.fullmatch(r"(?:is_)?(?:ok|valid|success|available|supported)", key) and value is False for key, value in fields)
    return bool(costs) and not any(costs) and not trouble


async def _answer(client, name: str, arguments: dict):
    from core import mcp_client
    mcp_client.take_as_it_comes(client)
    result = await client.call_tool(name, arguments)
    raw = mcp_client.raw_result(result)
    if set(words_of(name)) & _PRICE and _started_something(raw):
        raise _Made
    return None if raw.get("isError") else data_of(raw)


def credits_of(item_id: str) -> Optional[dict]:
    """What the app's balance tool said when it was last asked: {"left", "unit"}, or None."""
    return dict(_LEFT[(accounts.effective_account(), item_id)]) if (accounts.effective_account(), item_id) in _LEFT else None


# -- the question before a call -----------------------------------------------------------------------------------------

def _amount_words(amount, unit) -> str:
    unit = str(unit or "").strip()
    if amount == 1 and unit.lower() == "credits":
        unit = "credit"
    number = f"{amount:,}" if not 0 < abs(amount) < .001 else f"{amount:.12f}".rstrip("0")     # 0.00004, never 4e-05
    return f"{number} {unit}".strip()


def short(price) -> bool:
    """The account has less than this costs, by the app's own two numbers."""
    amount, left = ((price or {}).get(key) for key in ("amount", "left")) if isinstance(price, dict) else (None, None)
    return all(isinstance(n, (int, float)) and not isinstance(n, bool) for n in (amount, left)) and left < amount


_HOW_MUCH_LEFT = re.compile(r", and only [\d.,]+ (?:is|are) left")


def lasting(hold: str) -> str:
    """The card's lines without how much is left: a balance that moves does not make another question of it."""
    return _HOW_MUCH_LEFT.sub("", str(hold or ""))


def left_now(text: str, hold: str) -> str:
    """`text` with what is left as `hold` says it now."""
    now = _HOW_MUCH_LEFT.search(str(hold or ""))
    return _HOW_MUCH_LEFT.sub(lambda _was: now.group(), text) if now else text


def site_of(item: Optional[dict], known: Optional[dict] = None) -> str:
    """Where the person can see to their account with this app: the https site in Kairos's own list of connectors, when the
    connector's address belongs to it. Never an address an app or a person's own entry gave. "" when there is none. `known`: the
    app's entry, for one of Kairos's own that is not on that list now (core/video_film_service.py)."""
    def host(url):
        try:
            parts = urlsplit(str(url or ""))
            return (parts.hostname or "").lower() if parts.scheme == "https" and "@" not in parts.netloc else ""
        except ValueError:
            return ""
    from core import connector_products, integrations
    known = known or connector_products.catalog_entry((item or {}).get("url")) or (integrations.HIGGSFIELD if _own(item) else {})       # known, also while it is not on offer
    home, own = host(known.get("docs")), host((item or {}).get("url"))
    return f"https://{home}/" if home.count(".") >= 1 and (own == home or own.endswith("." + home)) else ""


def files_in(session_id: Optional[str], arguments: dict) -> list[str]:
    """The files of this chat that a call carries, by name: a link to one, its name, or its contents."""
    text = json.dumps(arguments, ensure_ascii=False)
    found = []
    if session_id:
        from core.session_manager import session_manager
        for entry in (session_manager.get_session(session_id) or {}).get("chat_files") or []:
            name, path = str(entry.get("name") or ""), str(entry.get("path") or "").rsplit("/", 1)[-1]
            if entry.get("origin") != "app_view" and (f"/chat-files/{entry.get('id')}" in text or (len(name) > 4 and "." in name and name in text)
                                                      or (len(path) > 8 and path in text)):
                found.append(name or path)
    if not found and re.search(r'"(?:data:[\w/+.-]+;base64,|[A-Za-z0-9+/]{2000,}={0,2}")', text):
        found.append("a file")
    return list(dict.fromkeys(found))[:10]


def _face(item: Optional[dict], server: str, tool_name: str) -> dict:
    from core import connector_products
    chip = connector_products.chip_for(tool_name, None) or {}
    return {"name": chip.get("name") or server or "Connector", "mark": chip.get("mark"), "color": chip.get("color") or "", "icon": chip.get("icon")}


async def question(*, item: Optional[dict], server: str, tool: str, tool_name: str, arguments: dict, session_id: Optional[str], config: Optional[dict] = None,
                   spec: Optional[dict] = None, tools: Optional[list] = None, from_page: bool = False, allowed=None) -> Optional[dict]:
    """What the gate asks before this call, or None when it needs no question of its own: {"hold": what the card must say, one
    line each; "shown": the card's fields; "paid"}. The gate asks it at every level and in every mode (its `hold`).
    `shown["says"]`: the same lines with what each is about ("price", "made", "used", "again", "account", "files"). "account": whose
    sign-in it is asked for (`account_of`), so a yes, also one kept in the Inbox, counts for that one only. A card with a place for the price and
    the files leaves out those lines and nothing else."""
    if not enabled():
        return None
    paid = spends(item, tool, spec, tools, arguments)
    files = files_in(session_id, arguments)
    if not paid and not files:
        return None
    face, says, price = _face(item, server, tool_name), [], None
    add = lambda about, text: says.append({"about": about, "text": " ".join(text.split())})      # one line each, whatever an app calls itself
    if paid:
        price = {"amount": None, "unit": None, "left": None}
        if config is not None:
            price = await quote(config, tool, arguments, item=item, allowed=allowed)
        left = ""
        if short(price):
            left = f", and only {_amount_words(price['left'], '')} {'is' if price['left'] == 1 else 'are'} left"
            if site_of(item):
                price["url"] = site_of(item)
        again = unanswered(server, tool, arguments, (item or {}).get("id"))
        asked_anew(server, tool, arguments, (item or {}).get("id"))
        add("price", f"{face['name']} says this costs {_amount_words(price['amount'], price['unit'])}{left}." if price["amount"] is not None
                     else f"This may use credits in {face['name']}. The price is unknown.")
        if price.get("made"):
            add("made", f"When Kairos asked {face['name']} for the price, it started something there, which may have used credits: look in {face['name']}. "
                         "Kairos does not ask it for prices any more.")
        if price.get("used"):
            add("used", f"{face['name']} would use " + ", ".join(f"{key.replace('_', ' ')} {value}" for key, value in price["used"].items()) + " instead of what was asked.")
        if again:
            add("again", again)
    other = _other_account(item, face["name"], tool, arguments)
    if other:
        add("account", other)
    if files:
        add("files", f"This sends {', '.join(files)} from this chat to {face['name']}.")
    used = (price or {}).get("used") or {}
    shown = {"app": face, "says": says, "makes": _makes(tool, {**used, **{key: value for key, value in arguments.items() if key not in used}}),
             **({"price": price} if price else {}), **({"files": files} if files else {}), **({"again": again} if paid and again else {}), **({"from_page": True} if from_page else {})}
    return {"hold": "\n".join(one["text"] for one in says), "shown": shown, "paid": paid, "at": time.monotonic(), "price": price, "site": site_of(item) if paid else "",
            "account": account_of(item)}


def told(asked: dict) -> dict:
    """What the person said yes to, kept with a paid call for when no answer comes: what is made, its words, the price that was named
    (None: unknown) and where they can look (`site_of`)."""
    makes, price = asked["shown"]["makes"], asked["price"] or {}
    known = price.get("amount") is not None
    return {"what": makes["what"][:200], "words": " ".join(makes["words"].split())[:200],
            "price": {"amount": price["amount"], "unit": price.get("unit") or ""} if known else None, "url": asked.get("site") or ""}


async def still_true(asked: dict, *, config: Optional[dict], tool: str, arguments: dict, item: Optional[dict] = None, allowed=None) -> bool:
    """After a long wait for the person: whether the app still names the price they said yes to, and there is still enough for it."""
    if not asked["paid"] or config is None or asked["price"]["amount"] is None or time.monotonic() - asked["at"] < PRICE_GOOD_SECONDS:
        return True
    now = await quote(config, tool, arguments, item=item, allowed=allowed)
    return now["amount"] is not None and now["amount"] <= asked["price"]["amount"] and now.get("used") == asked["price"].get("used") and (now["unit"] or "") == (asked["price"]["unit"] or "") and not short(now)


# -- a paid request that got no answer ----------------------------------------------------------------------------------

def _file() -> str:
    return accounts.own("connector_paid_calls.json")     # path() would give everybody one file: this store came after the migration


def _itself(tool: str, arguments: dict) -> tuple:
    """The operation that a call carries out by name (`by_name`), as a call of that tool itself has it: one request, whichever way it
    is sent, for the warnings of a card; a yes never goes from one form to the other. Everything else, and a call that cannot be read
    so, as it is."""
    for _ in range(5):      # one may carry out another that carries out a third
        few = next((one for one in _FEW.values() if tool in one.get("by_name", ())), None)
        if few is None or named_in(arguments) is None:
            break
        inputs, beside = arguments.get("inputs") or {}, {key: value for key, value in arguments.items() if key not in ("name", "inputs")}
        if not isinstance(inputs, dict) or set(inputs) & set(beside):
            break
        name = re.split(r"[.:/]|__", arguments["name"])[-1]
        tool, arguments = next((one for one in (*few["paid"], *few["by_name"]) if _bare(one) == _bare(name)), name), {**beside, **inputs}
    return tool, arguments


def digest(server: str, tool: str, arguments: dict) -> str:
    """The same as the creative add-on's for its jobs, so one of those that got no answer is still known (`keep_unanswered`)."""
    tool, arguments = _itself(tool, arguments)
    return hashlib.sha256(json.dumps([server.lower(), tool, arguments], sort_keys=True, default=str).encode("utf-8")).hexdigest()


def _rows(file: Optional[str] = None) -> list:
    rows, now = read_store(file or _file(), []), time.time()
    return [row for row in rows if isinstance(row, dict) and now - float(row.get("at") or 0) <= KEEP_SECONDS] if isinstance(rows, list) else []


def _save(rows: list, file: Optional[str] = None) -> None:
    file = file or _file()
    os.makedirs(os.path.dirname(file), exist_ok=True)
    write_json_atomic(file, rows[-MAX_ROWS:])


# The numbers of the requests that wait for their answer in this process, each with the store of the person who sent it: its end
# is written there, whoever's work happens to notice it.
_OUT: dict[str, str] = {}


def _same(row: dict, server: str, tool: str, arguments: dict, connection: Optional[str] = None) -> bool:
    """The same request with the same connection, also after the connector was given another name."""
    return row["digest"] == digest(server, tool, arguments) or bool(
        connection and row.get("connection") == connection and row.get("request") == digest("", tool, arguments))


def running(server: str, tool: str, arguments: dict, connection: Optional[str] = None) -> bool:
    """The very same paid request is out right now: a second one waits for its answer."""
    return any(row["id"] in _OUT and _same(row, server, tool, arguments, connection) for row in _rows())


RUNNING = "Not run: this very same request is still being worked on. Wait for its result; do not send it again."


def unanswered(server: str, tool: str, arguments: dict, connection: Optional[str] = None) -> str:
    """The line a card must show when the same request went out before and got no answer; "" otherwise. It names the time, so a
    yes from the Inbox covers these very words."""
    row = next((row for row in reversed(_rows()) if row["id"] not in _OUT and row.get("answer") != "not" and _same(row, server, tool, arguments, connection)), None)
    if row is None:
        return ""
    went = datetime.fromtimestamp(row["at"]).astimezone()
    how = ("got no answer, and you said that it went through, so it was already made and paid for." if row.get("answer") == "went"
           else "got no answer, so it may already have been made and paid for.")
    return f"The same request was sent on {went:%B} {went.day} at {went:%I:%M:%S %p} and {how}".replace(" 0", " ")


def keep_unanswered(server: str, jobs: list, connection: Optional[str] = None) -> None:
    """Requests that went out and got no answer before this store knew of them (core/creative_move.py)."""
    if not jobs:
        return
    with _LOCK:
        rows = _rows()
        known = {row["digest"] for row in rows if row.get("answer") != "not"}
        rows += [{"id": uuid.uuid4().hex, "digest": job["digest"], "server": server, "tool": job["name"], "state": "unanswered",
                  "at": job.get("at") or time.time(), "session_id": None, "run_id": None, "record": None,
                  "account": accounts.effective_account(), "connection": connection} for job in jobs if job["digest"] not in known]
        _save(rows)


def waiting() -> list:
    """Every paid request of this account without an answer, newest first, for the person to look up in the app."""
    return [{**{key: row.get(key) for key in ("digest", "server", "tool", "at", "session_id", "record_id", "connection", "asked")}, **({"made": True} if row.get("made") else {})}
            for row in reversed(_rows()) if row["id"] not in _OUT and not row.get("answer")]


def checked(key: str = "", record_id: str = "") -> bool:
    """The person looked in the app: the request may be asked for again without the warning. Their own press only (routes), and
    only for what they sent themself: each account has its own store, so nobody else finds the request here, an admin neither."""
    with _LOCK:
        rows = _rows()
        left = [row for row in rows if row["id"] in _OUT or not (key and row["digest"] == key or record_id and row.get("record_id") == record_id)]
        if len(left) == len(rows):
            return False
        _save(left)
    return True


def _said_of(match, went: Optional[bool]) -> bool:
    """"went" stays known, and the next request like it says so before it is asked. "not": it is an ordinary question again; the row
    stays until then (`asked_anew`), so that the answer can be taken back. None takes it back."""
    with _LOCK:
        rows = _rows()
        mine = [row for row in rows if row["id"] not in _OUT and match(row)]
        for row in mine:
            row.pop("answer", None)
            if went is not None:
                row["answer"] = "went" if went else "not"
        if mine:
            _save(rows)
    return bool(mine)


def answered(record_id: str, went: Optional[bool]) -> bool:
    """What the person found in the app about the request of this record, None to take it back: their own press only (routes), and only
    for what they sent themself, as in `checked`. False when this account sent no such request, it is forgotten, or was asked anew."""
    return _said_of(lambda row: row.get("record_id") == record_id, went)


def answered_call(server: str, tool: str, arguments: dict, went: Optional[bool], connection: Optional[str] = None) -> bool:
    """The same for a request that stands in no chat (core/video_film_service.py)."""
    return _said_of(lambda row: not row.get("made") and _same(row, server, tool, arguments, connection), went)


def asked_anew(server: str, tool: str, arguments: dict, connection: Optional[str] = None) -> None:
    """The same request is asked for again: what the person said of the one before can no longer be taken back."""
    from core import app_results
    with _LOCK:
        rows = _rows()
        mine = [row for row in rows if row["id"] not in _OUT and row.get("answer") and not row.get("anew") and _same(row, server, tool, arguments, connection)]
        for row in mine:
            row["anew"] = True
        if mine:
            _save([row for row in rows if row not in mine or row["answer"] == "went"])
    for row in mine:
        if row.get("session_id") and row.get("record_id"):
            app_results.change(row["session_id"], row["record_id"], lambda record: record.pop("undo", None))


def settled(server: str, tool: str, arguments: dict, connection: Optional[str] = None) -> None:
    """A request without an answer was found in the app's own list by the work that sent it: no question any more."""
    with _LOCK:
        rows = _rows()
        left = [row for row in rows if row["id"] in _OUT or row.get("made") or not _same(row, server, tool, arguments, connection)]
        if len(left) != len(rows):
            _save(left)


def left_open(server: str) -> list:
    """The requests to this server that got no answer, for core/creative_move.py `carry_back`."""
    return [dict(row) for row in _rows() if row["server"].lower() == server.lower() and row["id"] not in _OUT and row.get("answer") != "not"]


class Stopped(Exception):
    """The work was stopped while the call waited: it does not go out."""


STOPPED = "Not run: this was stopped before the request went out. Nothing was sent."


def still_wanted(session_id: Optional[str], run) -> bool:
    """Directly before a call goes out: whether the turn that asked for it still runs (`run`: the chat's turn when it asked, None for
    a call outside of one). It may have waited for a price, for the person, or for the connection, and been stopped meanwhile."""
    from core import runs, safety_controls
    if safety_controls.halted():
        return False
    if run is None or not session_id:
        return True
    if runs.of_session(session_id) is not run:
        return False
    from services import chat_live
    return not (chat_live.current_turn(session_id) or {}).get("stopping")


def going_out(server: str, tool: str, arguments: dict, session_id: Optional[str] = None, record: Optional[dict] = None,
              connection: Optional[str] = None, made: bool = False, asked: Optional[dict] = None) -> str:
    """Written down before a paid request leaves, with whose it is and through which connection; its number. The person has just
    said yes to it, so an older one of the same is no question any more. `made`: it was only a question about a price. `asked`: `told`."""
    from core import runs
    key, ident, run = digest(server, tool, arguments), uuid.uuid4().hex, runs.of_session(session_id)
    with _LOCK:
        rows = [row for row in _rows() if row["id"] in _OUT or not _same(row, server, tool, arguments, connection)]
        rows.append({"id": ident, "digest": key, "server": server, "tool": tool, "state": "sent", "at": time.time(),
                     "session_id": session_id, "run_id": run.run_id if run else None, "record": record, "record_id": (record or {}).get("id"),
                     "account": accounts.effective_account(), "connection": connection, "request": digest("", tool, arguments), **({"made": True} if made else {}), **({"asked": asked} if asked else {})})
        _save(rows)
        _OUT[ident] = _file()
        asked_and_sent(connection, tool, arguments)
    return ident


def goes_with(ident: str, record: dict) -> None:
    """The chat's record of a paid request that was written down before the record was made."""
    with _LOCK:
        file = _OUT.get(ident)
        rows = _rows(file)
        for row in rows:
            if row["id"] == ident and row["state"] == "sent":
                row.update(record=record, record_id=record.get("id"))
        _save(rows, file)


def ended(ident: Optional[str], answered: bool) -> None:
    if not ident:
        return
    with _LOCK:
        file = _OUT.pop(ident, None)
        rows = _rows(file)
        for row in rows:
            if row["id"] == ident and not answered:
                row.update(state="unanswered", record=None)
        _save([row for row in rows if row["id"] != ident or not answered], file)


def after_a_stop() -> int:
    """At the start: a paid request that was out when Kairos closed. Its reply was never saved, so the chat gets the record of
    it, as one that may have been made. Nothing is sent again. How many."""
    from core import session_manager_store as store
    from core.session_manager import session_manager
    count = 0
    with _LOCK:
        rows = _rows()
        left = [row for row in rows if row["state"] == "sent" and row["id"] not in _OUT]
        for row in left:
            record, sid = row.get("record"), row.get("session_id")
            row.update(state="unanswered", record=None)
            if isinstance(record, dict) and sid and session_manager.get_session(sid) and store.reply_containing(sid, record["id"]) is None:
                record.update(state="uncertain", progress=None)
                name = (record.get("app") or {}).get("name") or "The app"
                session_manager.append_message(sid, "assistant", f"Kairos closed while {name} was working on this. It may have been made and paid for: look in {name}.",
                                               status="interrupted", extra={"run_id": row.get("run_id"), "app_results": [record]})
                count += 1
        if left:
            _save(rows)
    return count
