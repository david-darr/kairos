// The generated files and images a transcript links to, in transcript order, without repeats. Each message body keeps what
// it found with the text it found it in, so a streamed reply is read again only when its own text changes and every earlier
// message costs one comparison, not a search.
const LINK = /!?\[[^\]]*\]\(<?(\/generated-(?:images|files)\/[^\s)>]+)>?\)/g;

export function urlsInText(text) {
  const urls = [];
  for (const match of text.matchAll(LINK)) urls.push(match[1]);
  return urls;
}

// bodies: elements carrying the message's exact source in _rawText. scan is replaceable so a check can count the searches.
export function collectArtifactUrls(bodies, scan = urlsInText) {
  const seen = new Set(), urls = [];
  for (const body of bodies) {
    const text = body._rawText || '';
    if (body._artifactUrlsOf !== text) { body._artifactUrls = scan(text); body._artifactUrlsOf = text; }
    for (const url of body._artifactUrls) if (!seen.has(url)) { seen.add(url); urls.push(url); }
  }
  return urls;
}
