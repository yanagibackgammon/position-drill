import { createRemoteJWKSet, jwtVerify } from "jose";

const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"), {
  timeoutDuration: 5000, cooldownDuration: 30000, cacheMaxAge: 600000
});

export async function verifyGoogleClaims(token, clientId, keys = googleKeys) {
  if (typeof token !== "string" || token.length > 12000 || !clientId) throw new Error("Invalid credential");
  const { payload } = await jwtVerify(token, keys, {
    algorithms: ["RS256"],
    issuer: ["https://accounts.google.com", "accounts.google.com"],
    audience: clientId,
    requiredClaims: ["sub", "exp", "iat"],
    maxTokenAge: "1h",
    clockTolerance: 30
  });
  // Google sub is immutable. Never identify users by email or client input.
  if (typeof payload.sub !== "string" || !/^[0-9]{1,255}$/.test(payload.sub) ||
      (payload.azp !== undefined && payload.azp !== clientId)) throw new Error("Invalid subject or presenter");
  return {userId:payload.sub,nonce:payload.nonce,expiresAt:payload.exp};
}
// Retain the original subject-only helper for callers and signature tests.
export async function verifyGoogleCredential(token,clientId,keys=googleKeys){
  return (await verifyGoogleClaims(token,clientId,keys)).userId;
}

const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2,"0")).join("");
export function newSessionToken() {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}
export async function tokenHash(token) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))));
}
