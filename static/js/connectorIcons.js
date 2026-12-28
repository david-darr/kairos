// Connector brand icons (feat/connector-logos, 2026-12-03): which Simple Icons file (static/vendor/simple-icons/, CC0, version
// 16.38.0) draws a connector product, and its official brand colour. Keys are a product's id or name with everything but
// letters and digits dropped and lower-cased (connectorIconKey). FALLBACKS lists the products Simple Icons has no icon for
// (brands that asked to be removed, or never added): they keep their bundled mark or the initial on their colour.
// scripts/test_connector_logos.py checks that every product Kairos knows is in one list or the other.
export const ICONS = {"gmail":["gmail","EA4335"],"googledrive":["googledrive","4285F4"],"googlecalendar":["googlecalendar","4285F4"],"googledocs":["googledocs","4285F4"],"googlesheets":["googlesheets","34A853"],"googleforms":["googleforms","7248B9"],"googleslides":["googleslides","FBBC04"],"google":["google","4285F4"],"notion":["notion","000000"],"linear":["linear","5E6AD2"],"atlassian":["atlassian","0052CC"],"jira":["jira","0052CC"],"confluence":["confluence","172B4D"],"github":["github","181717"],"gitlab":["gitlab","FC6D26"],"figma":["figma","F24E1E"],"hubspot":["hubspot","FF7A59"],"asana":["asana","F06A6A"],"box":["box","0061D5"],"intercom":["intercom","6AFDEF"],"datadog":["datadog","632CA6"],"netlify":["netlify","00C7B7"],"square":["square","3E4348"],"telegram":["telegram","26A5E4"],"discord":["discord","5865F2"],"signal":["signal","3B45FD"],"matrix":["matrix","000000"],"mattermost":["mattermost","0058CC"],"whatsapp":["whatsapp","25D366"],"imessage":["imessage","34DA50"],"airtable":["airtable","18BFFF"],"algolia":["algolia","003DFF"],"alltrails":["alltrails","142800"],"betterstack":["betterstack","000000"],"buildkite":["buildkite","14CC80"],"calendly":["calendly","006BFF"],"circleci":["circleci","343434"],"clickup":["clickup","7B68EE"],"cloudflare":["cloudflare","F38020"],"cloudinary":["cloudinary","3448C5"],"dropbox":["dropbox","0061FF"],"grafana":["grafana","F46800"],"huggingface":["huggingface","FFD21E"],"indeed":["indeed","003A9B"],"miro":["miro","050038"],"mixpanel":["mixpanel","7856FF"],"n8nofficial":["n8n","FF91AC"],"n8n":["n8n","FF91AC"],"neon":["neon","34D59A"],"paypal":["paypal","002991"],"postman":["postman","FF6C37"],"prismapostgres":["prisma","2D3748"],"railway":["railway","0B0D0E"],"robinhood":["robinhood","CCFF00"],"sentry":["sentry","362D59"],"strava":["strava","FC4C02"],"stripe":["stripe","635BFF"],"supabase":["supabase","3FCF8E"],"todoist":["todoist","E44332"],"trivago":["trivago","E32851"],"unrealengine":["unrealengine","0E1128"],"vercel":["vercel","000000"],"webflow":["webflow","146EF5"],"wolfram":["wolfram","DD1100"],"wordpresscom":["wordpress","21759B"],"wordpress":["wordpress","21759B"],"zapier":["zapier","FF4F00"]};
export const FALLBACKS = ["slack","canva","monday","mondaycom","klaviyo","semgrep","microsoft","microsoftlearn","outlook","onedrive","teams","sharepoint","amplitude","attio","awsknowledge","close","comfycloud","context7","craft","deepwiki","fireflies","gamma","globalping","kiwi","motherduck","plaid","twelvedata","twilio","twiliodocs","higgsfield","email","bluebubbles","irc","emailimap","notify","webhooks"];

/** "Google Drive" / "google_drive" -> "googledrive". */
export const connectorIconKey = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** { src, color } for a product (by mark or product id), or null when it keeps its fallback mark. */
export function connectorIcon(...names) {
  for (const name of names) {
    const hit = ICONS[connectorIconKey(name)];
    if (hit) return { src: `/static/vendor/simple-icons/${hit[0]}.svg`, color: `#${hit[1]}` };
  }
  return null;
}
