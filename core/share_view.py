"""What a shared item looks like to someone who is not signed in here (Share build, 2026-12-13): the pages and frames
behind the /s/ routes (routes/share_routes.py), and the bundle another Kairos downloads (the same content, as data).

Everything here reads the item as its owner (the caller wraps it in core/accounts.as_account) and only reads: nothing in
this module writes an item. The pieces:

- the viewer page: no Kairos shell, no chat, no composer, no Ask Kairos; a title, who shared it, the item in sandboxed
  frames, and a small script that asks for the version every minute and reloads the frames when it changed;
- a make's frame: an app runs under core/chat_makes.py's policy (no network at all) with Kairos's bridge replaced by a
  read-only one, so `kairos.storage` reads what the owner saved and refuses every write; a document, a diagram or code
  is the same static file the export makes (scripts off);
- a board's page: core/design_render.py's own render, its asset and font addresses pointed back at the share's routes,
  under a policy that names only those two folders.
"""
from __future__ import annotations

import html as html_lib
import json
import re
from typing import Optional

from core.frame_style import FRAME_SCROLLBARS
from core import chat_makes, design_formats, design_html, design_render, design_store

MAX_STORAGE_SNAPSHOT = chat_makes.STORAGE_QUOTA
PAGE_SCRIPT_SECONDS = 60
FONT_URL = re.compile(r'url\("(?P<base>[^"]*?)/(?P<folder>[A-Za-z0-9_.-]+)/(?P<file>[A-Za-z0-9_.-]+\.(?:woff2?|ttf|otf))"\)')


# -- an app's read-only bridge -----------------------------------------------------------------------------------------

SHARE_SHIM = r"""(function(){var S=__STORAGE__,RO='This app is shared read-only: it cannot save.';
function rej(){return Promise.reject(new Error(RO));}
function copy(v){return v===undefined?null:JSON.parse(JSON.stringify(v));}
var store={get:function(k){return Promise.resolve(copy(S[String(k)]));},keys:function(){return Promise.resolve(Object.keys(S).sort());},set:rej,remove:rej,clear:rej};
try{Object.freeze(store);}catch(e){}
var api={send:function(){},open:function(){},theme:{},storage:store};
try{Object.defineProperty(window,'kairos',{value:api,configurable:false,writable:false});}catch(e){window.kairos=api;}
['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCIceCandidate','RTCSessionDescription','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver'].forEach(function(k){try{Object.defineProperty(window,k,{value:undefined,configurable:false,writable:false});}catch(e){}});
})();"""


def _script_text(text: str) -> str:
    return text.replace("</", "<\\/").replace("<!--", "<\\!--")


def make_storage(make_id: str) -> dict:
    """What the owner's app has saved, as the read-only bridge serves it (empty past the quota's own size)."""
    values = chat_makes._storage(make_id)
    return values if chat_makes.storage_bytes(values) <= MAX_STORAGE_SNAPSHOT else {}


def make_frame_page(make_id: str, origin: str, version: Optional[int] = None) -> tuple[str, str]:
    """(the page, its Content-Security-Policy header) for a make's frame, read-only: an app with the read-only bridge and
    the app policy plus `sandbox`; any other make as the static export (scripts off)."""
    data = chat_makes.get(make_id)
    text = chat_makes.content(make_id, version)
    return frame_from(data["type"], data["title"], text, make_storage(make_id) if data["type"] == "app" else {}, origin)


def frame_from(kind: str, title: str, text: str, storage: dict, origin: str) -> tuple[str, str]:
    """The same frame from plain content: a shared make here (above) and a shared copy another Kairos shows
    (core/shared_with_me.py), so both run under one policy."""
    if kind != "app":
        return chat_makes.static_page(kind, title, text), chat_makes.EXPORT_STATIC_POLICY + "; frame-ancestors 'self'; sandbox"
    stored = json.dumps(storage or {}, ensure_ascii=False).replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    policy = chat_makes.csp(origin).replace("; frame-ancestors 'self'", "").replace("&", "&amp;").replace('"', "&quot;")
    scripts = "".join(f'<script src="{origin}{chat_makes.VENDOR}{name}"></script>' for name in chat_makes.libraries(text, origin))
    head = (chat_makes.DNS_PREFETCH_OFF + '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy + '">'
            '<meta name="viewport" content="width=device-width, initial-scale=1">'
            "<style>" + chat_makes.BASE_STYLE + "</style><script>" + SHARE_SHIM.replace("__STORAGE__", stored) + "</script>" + scripts)
    return "<!doctype html><html><head>" + head + "</head>" + text, chat_makes.frame_header(origin)


# -- a board ---------------------------------------------------------------------------------------------------------

def board_csp(origin: str, token: str) -> str:
    """A board's header policy for a share: the render's own, with the asset and font folders of THIS share only (the
    app's design routes are not named), and sandboxed in its header as well as by the page's frame."""
    base = origin.rstrip("/")
    return ("default-src 'none'; style-src 'unsafe-inline'; "
            f"font-src {base}/s/{token}/font/; img-src data: {base}/s/{token}/asset/; "
            f"script-src '{design_render.VIEWER_HASH}'; "
            "connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; "
            "frame-ancestors 'self'; sandbox allow-scripts")


def board_page(design_id: str, slug: str, token: str) -> str:
    """One board of the design as it is now, with its pictures and fonts read from this share's own routes."""
    page = design_render.render_document(design_id, slug, font_base=f"/s/{token}/font")
    return design_html.ASSET_PATH.sub(lambda m: f"/s/{token}/asset/{m.group(0)[len('assets/'):]}", page)


def board_list(design_id: str) -> list[dict]:
    data = design_store.manifest(design_id)
    out = []
    for slug, info in design_store.ordered_boards(data):
        out.append({"slug": slug, "title": info.get("title") or slug, "w": int(info.get("w") or 800), "h": int(info.get("h") or 600),
                    "grows": design_formats.grows(info), "label": design_formats.label(info)})
    return out


def version_of(kind: str, item_id: str) -> int:
    if kind == "make":
        return int(chat_makes.get(item_id)["latest"])
    return int(design_store.manifest(item_id).get("version", 0))


def title_of(kind: str, item_id: str) -> str:
    if kind == "make":
        return chat_makes.get(item_id)["title"]
    return design_store.manifest(item_id).get("title") or "Untitled design"


# -- the viewer page -------------------------------------------------------------------------------------------------

PAGE_STYLE = FRAME_SCROLLBARS + """:root{color-scheme:light dark;--bg:#f6f3ec;--ink:#201c14;--dim:#6b6455;--line:rgba(120,110,90,.3);--card:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#17150f;--ink:#efe9da;--dim:#a39b88;--line:rgba(200,190,160,.25);--card:#1f1c14}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,sans-serif}
header{padding:14px 20px;border-bottom:1px solid var(--line);display:flex;gap:12px;align-items:baseline;flex-wrap:wrap}
h1{font-size:18px;margin:0}.meta{color:var(--dim);font-size:13px}
.pill{font-size:12px;border:1px solid var(--line);border-radius:999px;padding:1px 9px;color:var(--dim)}
.note{margin:12px 20px;padding:10px 14px;border:1px solid var(--line);border-radius:10px;background:var(--card);font-size:14px}
.note button{font:inherit;margin-left:8px;padding:3px 10px;border-radius:8px;border:1px solid var(--line);background:transparent;color:inherit;cursor:pointer}
main{padding:16px 20px 40px}.stage{background:var(--card);border:1px solid var(--line);border-radius:10px;overflow:hidden}
.stage iframe{display:block;border:0;width:100%;height:76vh}
.board{margin:0 0 22px}.board h2{font-size:13px;font-weight:600;margin:0 0 6px;color:var(--dim)}
.board .box{overflow:hidden;border:1px solid var(--line);border-radius:6px;background:#fff}
.board iframe{border:0;transform-origin:0 0;display:block;background:#fff}
#ended{display:none;margin:20px;padding:16px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
"""

PAGE_SCRIPT = r"""(function(){var T=document.body.dataset.token,V=document.body.dataset.version,ended=false;
function fit(){document.querySelectorAll('.board').forEach(function(b){var f=b.querySelector('iframe'),box=b.querySelector('.box');var w=+f.dataset.w,h=+(f.dataset.h);var avail=b.clientWidth,s=Math.min(1,avail/w);f.style.width=w+'px';f.style.height=h+'px';f.style.transform='scale('+s+')';box.style.height=(h*s)+'px';box.style.width=Math.min(avail,w*s)+'px';});}
window.addEventListener('resize',fit);fit();
window.addEventListener('message',function(e){var d=e.data||{};document.querySelectorAll('.board iframe').forEach(function(f){if(f.contentWindow!==e.source)return;
if(d.type==='kd-size'&&f.dataset.grows==='1'&&typeof d.height==='number'&&d.height>0&&d.height<20000){f.dataset.h=String(Math.ceil(d.height));fit();}
if(d.type==='kd-goto'){var want=String(d.board||'').toLowerCase();document.querySelectorAll('.board').forEach(function(b){if(b.dataset.slug===want||(b.dataset.title||'').toLowerCase()===want)b.scrollIntoView({behavior:'smooth',block:'start'});});}});});
function reload(){document.querySelectorAll('iframe').forEach(function(f){var n=f.cloneNode(false);f.parentNode.replaceChild(n,f);});setTimeout(fit,0);}
function end(){ended=true;document.querySelector('main').style.display='none';document.getElementById('ended').style.display='block';}
function poll(){if(ended)return;fetch('/s/'+T+'/version',{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'}).then(function(r){if(!r.ok){end();return null;}return r.json();}).then(function(j){if(j&&String(j.version)!==V){V=String(j.version);reload();}}).catch(function(){});}
setInterval(poll,__SECONDS__*1000);
var copy=document.getElementById('copy-invite');if(copy)copy.addEventListener('click',function(){var u=location.origin+location.pathname;(navigator.clipboard?navigator.clipboard.writeText(u):Promise.reject()).then(function(){copy.textContent='Copied'},function(){copy.textContent='Copy failed'});});
})();"""


def page_csp(nonce: str) -> str:
    return ("default-src 'none'; style-src 'unsafe-inline'; img-src data:; "
            f"script-src 'nonce-{nonce}'; frame-src 'self'; connect-src 'self'; "
            "form-action 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'")


CODE_SCRIPT = r"""(function(){var T=document.body.dataset.token,K='kairos-share-install',I;
try{I=localStorage.getItem(K);}catch(e){}
if(!I||!/^web-[0-9a-f]{32}$/.test(I)){var a=new Uint8Array(16);crypto.getRandomValues(a);I='web-'+Array.prototype.map.call(a,function(b){return('0'+b.toString(16)).slice(-2);}).join('');try{localStorage.setItem(K,I);}catch(e){}}
var send=document.getElementById('send'),open=document.getElementById('open'),code=document.getElementById('code'),say=document.getElementById('say'),step=document.getElementById('step2');
function post(path,body){return fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'}).then(function(r){return r.json().catch(function(){return{};}).then(function(j){if(!r.ok)throw new Error(j.detail||'That did not work. Try again.');return j;});});}
send.addEventListener('click',function(){send.disabled=true;say.textContent='Sending...';post('/s/a/request-code',{token:T,install:I}).then(function(j){say.textContent='A code was emailed to '+(j.sent_to||'you')+'. It works for 10 minutes.';step.hidden=false;send.textContent='Send a new code';code.focus();},function(e){say.textContent=e.message;}).then(function(){send.disabled=false;});});
function go(){var c=code.value.trim();if(!/^[0-9]{6}$/.test(c)){say.textContent='Enter the 6 digits from the email.';return;}open.disabled=true;post('/s/a/verify-code',{token:T,install:I,code:c,label:'Browser'}).then(function(j){location.replace('/s/'+j.key);},function(e){say.textContent=e.message;open.disabled=false;});}
open.addEventListener('click',go);code.addEventListener('keydown',function(e){if(e.key==='Enter')go();});
var copy=document.getElementById('copy-invite');if(copy)copy.addEventListener('click',function(){var u=location.origin+location.pathname;(navigator.clipboard?navigator.clipboard.writeText(u):Promise.reject()).then(function(){copy.textContent='Copied'},function(){copy.textContent='Copy failed'});});
})();"""
CODE_STYLE = (".gate{max-width:460px;margin:48px auto;padding:24px;border:1px solid var(--line);border-radius:12px;background:var(--card)}"
              ".gate h2{margin:0 0 8px;font-size:18px}.gate p{margin:0 0 14px;color:var(--dim)}.gate .row{display:flex;gap:8px;flex-wrap:wrap}"
              ".gate input{flex:1;min-width:140px;font:inherit;font-size:18px;letter-spacing:.2em;padding:8px 10px;border:1px solid var(--line);"
              "border-radius:8px;background:var(--bg);color:var(--ink)}.gate button{font:inherit;padding:8px 14px;border-radius:8px;"
              "border:1px solid var(--line);background:var(--ink);color:var(--bg);cursor:pointer}.gate button:disabled{opacity:.6}"
              "#step2{margin-top:14px}#say{min-height:1.5em;margin-top:12px;color:var(--ink)}.gate .small{font-size:13px;margin-top:18px}")


def code_page(grant: dict, token: str, nonce: str, *, sharer: str, sent_to: str) -> str:
    """An invitation opened in a browser (David, 2026-12-13: the code first, even to view): a 6-digit code goes to the
    invited address, and the right one opens the item at a page of its own (/s/<key>). The item is not on this page."""
    esc = html_lib.escape
    title = title_of(grant["kind"], grant["item_id"])
    edit = (" Editing happens in Kairos." if grant["role"] == "editor" else "")
    return ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            '<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">'
            f"<title>{esc(title)}</title><style>{PAGE_STYLE}{CODE_STYLE}</style></head>"
            f'<body data-token="{token}"><header><h1>{esc(title)}</h1><span class="meta">Shared by {esc(sharer)}</span></header>'
            f'<main><div class="gate"><h2>Confirm it is you</h2><p>This was shared with {esc(sent_to)}. To open it, get a 6-digit '
            'code at that address.</p><div class="row"><button type="button" id="send">Email me a code</button></div>'
            '<div id="step2" hidden><div class="row"><input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" '
            'placeholder="6-digit code" aria-label="Code from the email"><button type="button" id="open">Open</button></div></div>'
            '<p id="say" role="status"></p>'
            f'<p class="small">If you use Kairos, add it instead: Library, then Makes, then Shared with you, then Add a shared item, '
            f'with this page\'s address.{edit} <button type="button" id="copy-invite">Copy invite link</button></p></div></main>'
            f'<script nonce="{nonce}">{_script_text(CODE_SCRIPT)}</script></body></html>')


def viewer_page(grant: dict, token: str, nonce: str, *, sharer: str) -> str:
    """The page a browser opens: the item read-only, nothing of Kairos around it. `token` is a link's token, or for an
    invitation the access key the browser got with the emailed code (code_page): its address is never offered to copy."""
    esc = html_lib.escape
    kind, item_id = grant["kind"], grant["item_id"]
    title, version = title_of(kind, item_id), version_of(kind, item_id)
    notes = ""
    if grant["scope"] == "person":
        invite = ("You were invited to edit this. Editing happens in Kairos: open Library, then Makes, then Shared with you, "
                  "choose Add a shared item and paste the link from your invitation email. This page is view only."
                  if grant["role"] == "editor" else
                  "You were invited to view this. If you use Kairos, you can add it to Library, Makes, Shared with you with "
                  "Add a shared item and the link from your invitation email.")
        notes = f'<div class="note">{esc(invite)}</div>'
    if kind == "make":
        body = (f'<div class="stage"><iframe title="{esc(title)}" sandbox="allow-scripts allow-forms" '
                f'src="/s/{token}/frame" referrerpolicy="no-referrer"></iframe></div>')
    else:
        boards = []
        for board in board_list(item_id):
            boards.append(
                f'<section class="board" data-slug="{esc(board["slug"])}" data-title="{esc(board["title"])}">'
                f'<h2>{esc(board["title"])} <span class="meta">{esc(board["label"])}</span></h2><div class="box">'
                f'<iframe title="{esc(board["title"])}" sandbox="allow-scripts" src="/s/{token}/board/{esc(board["slug"])}" '
                f'referrerpolicy="no-referrer" data-w="{board["w"]}" data-h="{board["h"]}" data-grows="{1 if board["grows"] else 0}"></iframe>'
                "</div></section>")
        body = "".join(boards) or '<p class="meta">This design has no boards yet.</p>'
    role = "Can edit in Kairos" if grant["scope"] == "person" and grant["role"] == "editor" else "View only"
    return ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            '<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">'
            f"<title>{esc(title)}</title><style>{PAGE_STYLE}</style></head>"
            f'<body data-token="{token}" data-version="{version}"><header><h1>{esc(title)}</h1>'
            f'<span class="pill">{esc(role)}</span><span class="meta">Shared by {esc(sharer)}</span></header>{notes}'
            f'<main>{body}</main><div id="ended"><strong>This share has ended.</strong><br>'
            "The link expired or was turned off, or the item was removed.</div>"
            f'<script nonce="{nonce}">{_script_text(PAGE_SCRIPT.replace("__SECONDS__", str(PAGE_SCRIPT_SECONDS)))}</script></body></html>')


# -- the bundle another Kairos downloads -------------------------------------------------------------------------------

_STYLE = re.compile(r"<style>(?P<css>.*?)</style><style id=\"kd-live-tokens\"></style></head><body ", re.S)
_BODY = re.compile(r'<body data-kd-board="(?P<slug>[^"]*)" data-kd-frame="(?P<frame>[^"]*)">(?P<source>.*)</body></html>\s*$', re.S)


def _split_board(page: str) -> Optional[dict]:
    """A rendered board page as its parts (the style block and the board's own HTML): the other Kairos builds its page
    again from these with its own template, so it never runs a document this one wrote."""
    css, body = _STYLE.search(page), _BODY.search(page)
    if not css or not body:
        return None
    return {"css": css.group("css"), "source": body.group("source")}


def bundle(grant: dict, *, sharer: str) -> dict:
    """The item for another Kairos: a make's content and read-only storage, or a design's boards (style and HTML, no
    script), with the names of the pictures and fonts it fetches separately. Plain data."""
    kind, item_id = grant["kind"], grant["item_id"]
    base = {"kind": kind, "role": grant["role"], "sharer": sharer, "expires": grant.get("expires"),
            "title": title_of(kind, item_id), "version": version_of(kind, item_id)}
    if kind == "make":
        data = chat_makes.get(item_id)
        return base | {"type": data["type"], "language": data.get("language"), "updated": data.get("updated"),
                       "content": chat_makes.content(item_id), "storage": make_storage(item_id) if data["type"] == "app" else {}}
    data = design_store.manifest(item_id)
    boards, assets, fonts = [], set(), set()
    for slug, info in design_store.ordered_boards(data):
        page = design_render.render_document(item_id, slug, font_base="/s-font", viewer=False, data=data)
        parts = _split_board(page)
        if parts is None:
            continue
        for match in design_html.ASSET_PATH.finditer(parts["source"] + parts["css"]):
            assets.add(match.group(0)[len("assets/"):])
        for match in FONT_URL.finditer(parts["css"]):
            fonts.add((match.group("folder"), match.group("file")))
        boards.append({"slug": slug, "title": info.get("title") or slug, "w": int(info.get("w") or 800), "h": int(info.get("h") or 600),
                       "grows": design_formats.grows(info), "frame": info.get("frame") or "none", "label": design_formats.label(info), **parts})
    return base | {"updated": data.get("updated"), "boards": boards, "assets": sorted(assets),
                   "fonts": [{"folder": f, "file": n} for f, n in sorted(fonts)]}
