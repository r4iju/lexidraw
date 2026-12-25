import "server-only";
import { unstable_cache } from "next/cache";
import env from "@packages/env";
import { errorCode } from "~/server/auth/error-code";

const DAY = 24 * 60 * 60;

/** A relay login of two days, made once for each `day` it is handed out. */
const loginOf = unstable_cache(
  async (domain: string, _day: number) => {
    const response = await fetch(
      `https://${domain}/api/v1/turn/credential?secretKey=${process.env.METERED_SECRET_KEY}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expiryInSeconds: 2 * DAY, label: "rooms" }),
        signal: AbortSignal.timeout(3000),
      },
    );
    if (!response.ok)
      throw new Error(`The relay made no login (${response.status})`);
    const { username, password } = (await response.json()) as {
      username?: string;
      password?: string;
    };
    if (!username || !password) throw new Error("The relay made no login");
    return { username, credential: password };
  },
  ["relay-login"],
  { revalidate: 2 * DAY },
);

/**
 * How a caller's browser finds its peers in a room. Only a signed-in one gets
 * the relay, which carries what cannot go directly: it alone needs a login,
 * and one side of a pair having it is enough. The login lasts two days where
 * the relay's `METERED_DOMAIN` and `METERED_SECRET_KEY` are set, and is the
 * configured one otherwise.
 */
export async function iceServersFor(
  signedIn: boolean,
): Promise<RTCIceServer[]> {
  const servers = env.ICE_SERVER_CONFIG;
  if (!signedIn) return servers.filter((server) => !("credential" in server));

  const domain = process.env.METERED_DOMAIN;
  if (!domain || !process.env.METERED_SECRET_KEY) return servers;
  try {
    const login = await loginOf(domain, Math.floor(Date.now() / (DAY * 1000)));
    return servers.map((server) =>
      "credential" in server ? { ...server, ...login } : server,
    );
  } catch (error) {
    console.error("[rooms] relay login not made", { error: errorCode(error) });
    return servers;
  }
}
