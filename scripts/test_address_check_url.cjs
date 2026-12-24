// Only the Kairos address check page goes to the person's own browser (electron/addressCheck.js); every other
// address keeps the app's normal link handling.
const assert = require("assert");
const path = require("path");
const { isAddressCheckUrl, connectOrigin } = require(path.join(__dirname, "..", "electron", "addressCheck.js"));

const env = {};
const id = "AbCdEf0123456789_-xyzQ";
const cases = [
  [`https://connect.kairos-agents.com/v1/claims/${id}/verify`, true, "the check page"],
  [`https://CONNECT.kairos-agents.com/v1/claims/${id}/verify`, true, "host case does not matter"],
  [`https://connect.kairos-agents.com/v1/claims/${id}/verify?x=1`, true, "a query string is fine"],
  [`https://connect.kairos-agents.com/v1/claims/${id}`, false, "the signed status, not a page"],
  [`https://connect.kairos-agents.com/v1/admin/stuck`, false, "owner routes"],
  [`https://connect.kairos-agents.com/v1/claims/${id}/verify/../../admin`, false, "path tricks are normalised away"],
  [`http://connect.kairos-agents.com/v1/claims/${id}/verify`, false, "plain http"],
  [`https://evil.kairos-agents.com/v1/claims/${id}/verify`, false, "another subdomain"],
  [`https://connect.kairos-agents.com.evil.com/v1/claims/${id}/verify`, false, "a lookalike host"],
  [`https://user:pw@connect.kairos-agents.com/v1/claims/${id}/verify`, false, "credentials in the address"],
  [`https://example.com/`, false, "an ordinary link"],
  ["javascript:alert(1)", false, "a script address"],
  ["not a url", false, "garbage"],
];
for (const [url, expected, why] of cases) assert.strictEqual(isAddressCheckUrl(url, env), expected, `${why}: ${url}`);

// A test deployment named by KAIROS_CONNECT_URL replaces the default; the default then no longer matches.
const local = { KAIROS_CONNECT_URL: "http://127.0.0.1:8787" };
assert.strictEqual(connectOrigin(local), "http://127.0.0.1:8787");
assert.strictEqual(isAddressCheckUrl(`http://127.0.0.1:8787/v1/claims/${id}/verify`, local), true, "local test Worker");
assert.strictEqual(isAddressCheckUrl(`https://connect.kairos-agents.com/v1/claims/${id}/verify`, local), false, "default when overridden");
const staging = { KAIROS_CONNECT_URL: "https://connect-staging.example.com/" };
assert.strictEqual(isAddressCheckUrl(`https://connect-staging.example.com/v1/claims/${id}/verify`, staging), true, "https override");
assert.strictEqual(connectOrigin({ KAIROS_CONNECT_URL: "::bad::" }), "https://connect.kairos-agents.com", "bad override falls back");

console.log(`PASS: address check addresses (${cases.length + 5} cases)`);
