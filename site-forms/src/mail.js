// Builds the raw email. No library: a plain-text message with a handful of
// headers. Every header value passes through headerSafe, so a CR or LF in the
// visitor's text can never start a new header.

const enc = new TextEncoder();

// Turns line breaks and other control characters into spaces, so a value
// can only ever be one header line.
export function headerSafe(value) {
  return String(value).replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ").trim();
}

function b64(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function wrap76(text) {
  return text.match(/.{1,76}/g)?.join("\r\n") ?? "";
}

// RFC 2047 encoded words for a header with non-ASCII text, a few characters per word.
export function encodeHeaderText(text) {
  const safe = headerSafe(text);
  if (/^[\x20-\x7e]*$/.test(safe)) return safe;
  const chars = [...safe];
  const words = [];
  for (let i = 0; i < chars.length; i += 12) words.push(`=?UTF-8?B?${b64(enc.encode(chars.slice(i, i + 12).join("")))}?=`);
  return words.join(" ");
}

export const KIND_LABEL = { contact: "contact message", demo: "demo request" };

export function buildSubject(kind, name) {
  return encodeHeaderText(`Kairos website: ${KIND_LABEL[kind]} from ${headerSafe(name)}`);
}

export function buildBody({ kind, name, email, company, message, when }) {
  return [
    `Kind: ${KIND_LABEL[kind]}`,
    `Name: ${headerSafe(name)}`,
    `Email: ${email}`,
    `Company: ${company ? headerSafe(company) : "(not given)"}`,
    `Received: ${when.toISOString()}`,
    "",
    "Message:",
    message.replace(/\r\n?/g, "\n"),
    "",
  ].join("\n");
}

export function buildRawEmail({ from, to, fields, when, messageId }) {
  const lines = [
    `From: Kairos website <${headerSafe(from)}>`,
    `To: <${headerSafe(to)}>`,
    `Reply-To: <${headerSafe(fields.email)}>`,
    `Subject: ${buildSubject(fields.kind, fields.name)}`,
    `Date: ${when.toUTCString()}`,
    `Message-ID: <${headerSafe(messageId)}@${headerSafe(from).split("@")[1] || "localhost"}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(b64(enc.encode(buildBody({ ...fields, when }).replace(/\n/g, "\r\n")))),
    "",
  ];
  return lines.join("\r\n");
}
