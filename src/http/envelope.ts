/**
 * Response format shared with the Search Hub customer-search API
 * (dolphin-frontend: src/shared/utils/react-query/api/customer-360/search.types.ts),
 * so the frontend can parse every endpoint the same way:
 *
 *   { resultCode, messageList[], processDatetime, data }
 *
 * - resultCode: "0" = success, "1" = error (the real error codes are not agreed yet)
 * - messageList: [] on success; on error one entry per problem
 * - processDatetime: "yyyyMMddHHmmss" in Japan time
 * - data: snake_case keys; an empty object on error
 */
export interface ApiMessage {
    messageCode: string;
    fieldID: string[];
    message: string;
}

export interface ApiEnvelope<T> {
    resultCode: string;
    messageList: ApiMessage[];
    processDatetime: string;
    data: T;
}

export const RESULT_OK = "0";
export const RESULT_ERROR = "1";

/** Message codes the backend answers with. */
export const MessageCode = {
    unauthorized: "UNAUTHORIZED",
    sessionExpired: "SESSION_EXPIRED",
    forbidden: "FORBIDDEN",
    invalidRequest: "INVALID_REQUEST",
    emailAlreadyUsed: "EMAIL_ALREADY_USED",
    rateLimited: "RATE_LIMITED",
    notFound: "NOT_FOUND",
    internalError: "INTERNAL_ERROR",
} as const;

const jstFormat = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
});

/** "yyyyMMddHHmmss" in Japan time, for example "20261204153045". */
export function processDatetime(now: Date = new Date()): string {
    const part = Object.fromEntries(jstFormat.formatToParts(now).map((p) => [p.type, p.value]));
    return `${part.year}${part.month}${part.day}${part.hour}${part.minute}${part.second}`;
}

export function ok<T extends object>(data: T): ApiEnvelope<T> {
    return { resultCode: RESULT_OK, messageList: [], processDatetime: processDatetime(), data };
}

/** An error answer. `data` is empty unless the caller needs a value, for example the seconds to wait. */
export function fail(
    messageCode: string,
    message: string,
    fieldID: string[] = [],
    data: Record<string, unknown> = {},
): ApiEnvelope<Record<string, unknown>> {
    return {
        resultCode: RESULT_ERROR,
        messageList: [{ messageCode, fieldID, message }],
        processDatetime: processDatetime(),
        data,
    };
}

// JSON schemas for the API docs and the response serializer.

const messageSchema = {
    type: "object",
    properties: {
        messageCode: { type: "string", examples: ["UNAUTHORIZED"] },
        fieldID: { type: "array", items: { type: "string" } },
        message: { type: "string" },
    },
} as const;

const envelopeProperties = {
    resultCode: { type: "string", description: '"0" = success, "1" = error' },
    messageList: { type: "array", items: messageSchema },
    processDatetime: { type: "string", description: "yyyyMMddHHmmss, Japan time" },
} as const;

/** Schema of a successful response whose `data` has the given string properties. */
export function successSchema(dataProperties: Record<string, { type: "string"; description?: string }>) {
    return {
        type: "object",
        properties: {
            ...envelopeProperties,
            data: { type: "object", properties: dataProperties },
        },
    } as const;
}

/** Schema of every error response: `data` is empty. */
export const errorSchema = {
    type: "object",
    properties: { ...envelopeProperties, data: { type: "object", additionalProperties: true } },
} as const;
