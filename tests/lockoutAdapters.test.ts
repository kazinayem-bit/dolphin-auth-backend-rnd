import { describe, expect, it, vi } from "vitest";

import { createAccountStatusAdapter, createLoginLogAdapter, toLoginEvent } from "@/auth0/lockoutAdapters";

const options = (fetchImpl: typeof fetch) => ({
    domain: "example.jp.auth0.com",
    clientId: "id",
    clientSecret: "secret",
    fetchImpl,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Answers the token request, then whatever `answer` returns for the API call. */
function fakeFetch(answer: (url: string) => Response) {
    return vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/oauth/token")) return json({ access_token: "t", expires_in: 86400 });
        return answer(url);
    }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe("toLoginEvent", () => {
    it("keeps only what the counter needs", () => {
        expect(
            toLoginEvent({
                log_id: "9002",
                type: "fp",
                date: "2026-12-07T03:00:01.000Z",
                user_id: "auth0|u1",
                user_name: "USR000001",
                ip: "203.0.113.5",
                description: "Wrong email or password.",
            }),
        ).toEqual({
            id: "9002",
            type: "fp",
            date: "2026-12-07T03:00:01.000Z",
            userId: "auth0|u1",
            userName: "USR000001",
        });
    });

    it("leaves out an empty user id", () => {
        const event = toLoginEvent({ log_id: "1", type: "fu", date: "2026-12-07T03:00:01.000Z", user_name: "x" });

        expect(event).not.toHaveProperty("userId");
    });
});

describe("createLoginLogAdapter", () => {
    it("asks for login results since the time and reads every page", async () => {
        const page = (n: number, count: number) =>
            Array.from({ length: count }, (_, i) => ({
                log_id: `p${n}-${i}`,
                type: "fp",
                date: "2026-12-07T03:00:01.000Z",
                user_id: "auth0|u1",
                user_name: "a",
            }));
        const fetchImpl = fakeFetch((url) => {
            const pageNumber = Number(new URL(url).searchParams.get("page"));
            return json(pageNumber === 0 ? page(0, 100) : page(pageNumber, 7));
        });

        const events = await createLoginLogAdapter(options(fetchImpl)).fetchSince("2026-12-07T03:00:00.000Z");

        expect(events).toHaveLength(107);
        const call = String(fetchImpl.mock.calls.find((c) => String(c[0]).includes("/api/v2/logs"))?.[0]);
        const query = new URL(call).searchParams.get("q") ?? "";
        expect(query).toContain("date:[2026-12-07T03:00:00.000Z TO *]");
        expect(query).toContain("fp");
        expect(query).toContain("fu");
    });

    it("stops with an error instead of reading on when Auth0 answers an error", async () => {
        const fetchImpl = fakeFetch(() => json({ message: "Too many requests" }, 429));

        await expect(createLoginLogAdapter(options(fetchImpl)).fetchSince("2026-12-07T03:00:00.000Z")).rejects.toThrow(/429/);
    });

    it("gets one token and reuses it", async () => {
        const fetchImpl = fakeFetch(() => json([]));
        const adapter = createLoginLogAdapter(options(fetchImpl));

        await adapter.fetchSince("2026-12-07T03:00:00.000Z");
        await adapter.fetchSince("2026-12-07T03:00:05.000Z");

        const tokenCalls = fetchImpl.mock.calls.filter((c) => String(c[0]).endsWith("/oauth/token"));
        expect(tokenCalls).toHaveLength(1);
    });
});

describe("createAccountStatusAdapter", () => {
    const statusOf = async (answer: Response) =>
        createAccountStatusAdapter(options(fakeFetch(() => answer))).status("auth0|u1");

    it("says active for a verified account that is not blocked", async () => {
        expect(await statusOf(json({ blocked: false, email_verified: true }))).toBe("active");
    });

    it("says blocked for a blocked account, even if it was never verified", async () => {
        expect(await statusOf(json({ blocked: true, email_verified: false }))).toBe("blocked");
    });

    it("says pending when the email is not verified", async () => {
        expect(await statusOf(json({ email_verified: false }))).toBe("pending");
    });

    it("says pending when the account does not exist", async () => {
        expect(await statusOf(json({ message: "not found" }, 404))).toBe("pending");
    });

    it("throws on other errors, so the event is read again next time", async () => {
        await expect(statusOf(json({ message: "boom" }, 500))).rejects.toThrow(/500/);
    });
});
