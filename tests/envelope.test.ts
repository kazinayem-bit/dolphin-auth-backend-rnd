import { describe, expect, it } from "vitest";

import { fail, ok, processDatetime } from "@/http/envelope";

describe("processDatetime", () => {
    it("formats Japan time as yyyyMMddHHmmss", () => {
        // 2026-12-04 06:50:34 UTC is 15:50:34 in Japan
        expect(processDatetime(new Date("2026-12-04T06:50:34Z"))).toBe("20261204155034");
    });

    it("rolls over to the next day in Japan time", () => {
        expect(processDatetime(new Date("2026-12-31T15:00:00Z"))).toBe("20270101000000");
    });
});

describe("envelope", () => {
    it("wraps a success like Search Hub", () => {
        expect(ok({ user_id: "auth0|1" })).toEqual({
            resultCode: "0",
            messageList: [],
            processDatetime: expect.stringMatching(/^\d{14}$/),
            data: { user_id: "auth0|1" },
        });
    });

    it("wraps an error with one message and empty data", () => {
        expect(fail("INVALID_REQUEST", "Bad", ["email"])).toMatchObject({
            resultCode: "1",
            messageList: [{ messageCode: "INVALID_REQUEST", fieldID: ["email"], message: "Bad" }],
            data: {},
        });
    });
});
