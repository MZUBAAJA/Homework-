import crypto from "node:crypto";

export type StudentOAuthProvider = "google" | "microsoft" | "discord";

export interface OAuthConfig {
  publicBaseUrl: string;
  googleClientId?: string;
  googleClientSecret?: string;
  microsoftClientId?: string;
  microsoftClientSecret?: string;
  discordClientId?: string;
  discordClientSecret?: string;
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function buildStudentOAuthUrl(
  provider: StudentOAuthProvider,
  state: string,
  cfg: OAuthConfig,
  codeChallenge?: string
): string | null {
  const base = cfg.publicBaseUrl.replace(/\/$/, "");
  if (provider === "google") {
    if (!cfg.googleClientId) return null;
    const params = new URLSearchParams({
      client_id: cfg.googleClientId,
      redirect_uri: `${base}/auth/google/callback`,
      response_type: "code",
      scope: "openid email profile",
      access_type: "offline",
      prompt: "select_account",
      state,
      ...(codeChallenge ? { code_challenge: codeChallenge, code_challenge_method: "S256" } : {})
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  if (provider === "discord") {
    if (!cfg.discordClientId) return null;
    const params = new URLSearchParams({
      client_id: cfg.discordClientId,
      redirect_uri: `${base}/auth/discord/callback`,
      response_type: "code",
      scope: "identify",
      state,
      ...(codeChallenge ? { code_challenge: codeChallenge, code_challenge_method: "S256" } : {})
    });
    return `https://discord.com/oauth2/authorize?${params.toString()}`;
  }

  if (!cfg.microsoftClientId) return null;
  const params = new URLSearchParams({
    client_id: cfg.microsoftClientId,
    redirect_uri: `${base}/auth/microsoft/callback`,
    response_type: "code",
    scope: "openid email profile User.Read",
    prompt: "select_account",
    state,
    ...(codeChallenge ? { code_challenge: codeChallenge, code_challenge_method: "S256" } : {})
  });
  return `https://login.microsoftonline.com/common/oauth2/v2/authorize?${params.toString()}`;
}

export async function exchangeStudentOAuthCode(
  provider: "google" | "microsoft",
  code: string,
  cfg: OAuthConfig,
  codeVerifier?: string
): Promise<{ id: string; email: string; name?: string } | null> {
  const base = cfg.publicBaseUrl.replace(/\/$/, "");

  if (provider === "google") {
    if (!cfg.googleClientId || !cfg.googleClientSecret) return null;
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: cfg.googleClientId,
        client_secret: cfg.googleClientSecret,
        redirect_uri: `${base}/auth/google/callback`,
        grant_type: "authorization_code",
        ...(codeVerifier ? { code_verifier: codeVerifier } : {})
      })
    });
    if (!tokenRes.ok) return null;
    const tokenData = (await tokenRes.json()) as { access_token?: string };
    if (!tokenData.access_token) return null;

    const profileRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { authorization: `Bearer ${tokenData.access_token}` }
    });
    if (!profileRes.ok) return null;
    const profile = (await profileRes.json()) as {
      id?: string;
      email?: string;
      verified_email?: boolean;
      name?: string;
    };
    if (!profile.email || profile.verified_email !== true) return null;
    return { id: profile.id ?? profile.email, email: profile.email, name: profile.name };
  }

  if (!cfg.microsoftClientId || !cfg.microsoftClientSecret) return null;
  const tokenRes = await fetch("https://login.microsoftonline.com/common/oauth2/v2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: cfg.microsoftClientId,
      client_secret: cfg.microsoftClientSecret,
      redirect_uri: `${base}/auth/microsoft/callback`,
      grant_type: "authorization_code",
      ...(codeVerifier ? { code_verifier: codeVerifier } : {})
    })
  });
  if (!tokenRes.ok) return null;
  const tokenData = (await tokenRes.json()) as { access_token?: string };
  if (!tokenData.access_token) return null;

  const profileRes = await fetch("https://graph.microsoft.com/v1.0/me", {
    headers: { authorization: `Bearer ${tokenData.access_token}` }
  });
  if (!profileRes.ok) return null;
  const profile = (await profileRes.json()) as {
    id?: string;
    mail?: string;
    userPrincipalName?: string;
    displayName?: string;
  };
  const email = profile.mail ?? profile.userPrincipalName;
  if (!profile.id || !email) return null;
  return { id: profile.id, email, name: profile.displayName };
}

/**
 * Exchanges Discord OAuth2 code and returns the verified Discord user ID from /users/@me.
 */
export async function exchangeDiscordOAuthCode(
  code: string,
  cfg: OAuthConfig,
  codeVerifier?: string
): Promise<{ id: string; username: string } | null> {
  if (!cfg.discordClientId || !cfg.discordClientSecret) return null;
  const base = cfg.publicBaseUrl.replace(/\/$/, "");
  const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.discordClientId,
      client_secret: cfg.discordClientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: `${base}/auth/discord/callback`,
      ...(codeVerifier ? { code_verifier: codeVerifier } : {})
    })
  });
  if (!tokenRes.ok) return null;
  const tokenData = (await tokenRes.json()) as { access_token?: string };
  if (!tokenData.access_token) return null;

  const userRes = await fetch("https://discord.com/api/users/@me", {
    headers: { authorization: `Bearer ${tokenData.access_token}` }
  });
  if (!userRes.ok) return null;
  const user = (await userRes.json()) as { id?: string; username?: string };
  return user.id ? { id: user.id, username: user.username ?? user.id } : null;
}
