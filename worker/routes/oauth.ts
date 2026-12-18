// The OAuth page (decision 63): OAuth sign-ins to the Cloudflare API and Access applications with managed OAuth.
import { Hono } from "hono";
import type { OAuthResponse } from "../../shared/api.ts";
import type { AppEnv } from "../http.ts";
import { accountNames, managedOAuth, oauthSignIns } from "../oauth.ts";
import { allSources } from "../sources.ts";
import { sourceStates } from "../state.ts";

export const oauthRoutes = new Hono<AppEnv>();

oauthRoutes.get("/", async (c) => {
  const configured = await allSources(c.env);
  const states = await sourceStates(c.env.DB);
  const response: OAuthResponse = {
    signIns: await oauthSignIns(c.env.DB, accountNames(configured, states)),
    managedOAuth: managedOAuth(configured, states),
  };
  return c.json(response);
});
