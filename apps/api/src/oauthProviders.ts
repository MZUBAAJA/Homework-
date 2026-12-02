export type StudentOAuthProvider = "google" | "microsoft";

export interface OAuthConfig {
  publicBaseUrl: string;
  googleClientId?: string;
  googleClientSecret?: string;
  microsoftClientId?: string;
  microsoftClientSecret?: string;
}

export function buildStudentOAuthUrl(
  provider: StudentOAuthProvider,
  state: string,
  cfg: OAuthConfig
): string | null {
  const base = cfg.publicBaseUrl.replace(/\/$/, "");
  if (provider === "google") {
    if (!cfg.googleClientId) return null;
    const redirectUri = `${base}/auth/google/callback`;
    const params = new URLSearchParams({
      client_id: cfg.googleClientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid email profile",
      access_type: "offline",
      prompt: "select_account",
      state
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  if (!cfg.microsoftClientId) return null;
  const redirectUri = `${base}/auth/microsoft/callback`;
  const params = new URLSearchParams({
    client_id: cfg.microsoftClientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile User.Read",
    prompt: "select_account",
    state
  });
  return `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${params.toString()}`;
}

export async function exchangeStudentOAuthCode(
  provider: StudentOAuthProvider,
  code: string,
  cfg: OAuthConfig
): Promise<{ email: string; name?: string } | null> {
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
        grant_type: "authorization_code"
      })
    });
    if (!tokenRes.ok) return null;
    const tokenData = (await tokenRes.json()) as { access_token?: string };
    if (!tokenData.access_token) return null;

    const profileRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { authorization: `Bearer ${tokenData.access_token}` }
    });
    if (!profileRes.ok) return null;
    const profile = (await profileRes.json()) as { email?: string; name?: string };
    return profile.email ? { email: profile.email, name: profile.name } : null;
  }

  if (!cfg.microsoftClientId || !cfg.microsoftClientSecret) return null;
  const tokenRes = await fetch("https://login.microsoftonline.com/common/oauth2/v2.0/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: cfg.microsoftClientId,
      client_secret: cfg.microsoftClientSecret,
      redirect_uri: `${base}/auth/microsoft/callback`,
      grant_type: "authorization_code"
    })
  });
  if (!tokenRes.ok) return null;
  const tokenData = (await tokenRes.json()) as { access_token?: string };
  if (!tokenData.access_token) return null;

  const profileRes = await fetch("https://graph.microsoft.com/v1.0/me", {
    headers: { authorization: `Bearer ${tokenData.access_token}` }
  });
  if (!profileRes.ok) return null;
  const profile = (await profileRes.json()) as { mail?: string; userPrincipalName?: string; displayName?: string };
  const email = profile.mail ?? profile.userPrincipalName;
  return email ? { email, name: profile.displayName } : null;
}
