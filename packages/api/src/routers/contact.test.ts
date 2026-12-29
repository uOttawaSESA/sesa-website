import type { Database } from "@repo/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendMail = vi.hoisted(() => vi.fn());
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));

const { publicCaller } = await import("@repo/api/test/helpers");
// Contact requests never touch the database
const caller = publicCaller({} as Database);

const fetchMock = vi.fn<typeof fetch>();

const message = {
    firstName: "Ada",
    lastName: "Lovelace",
    email: "ada@example.com",
    topic: "Partnership",
    message: "Hello!",
    recaptchaToken: "token",
};

beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockImplementation(async () => Response.json({ success: true }));
    sendMail.mockResolvedValue({});
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
});

describe("contact.sendEmail", () => {
    it("sends the message so that SESA can reply to the sender", async () => {
        await caller.contact.sendEmail(message);

        expect(sendMail).toHaveBeenCalledOnce();
        const mail = sendMail.mock.calls[0]?.[0];
        expect(mail.replyTo).toContain(message.email);
        expect(mail.html).toContain(message.message);
    });

    it("sends nothing when reCAPTCHA fails", async () => {
        fetchMock.mockImplementation(async () => Response.json({ success: false }));

        await expect(caller.contact.sendEmail(message)).rejects.toThrow();
        expect(sendMail).not.toHaveBeenCalled();
    });

    it("errors when the mail can't be sent", async () => {
        sendMail.mockRejectedValue(new Error("Mail server is down"));
        await expect(caller.contact.sendEmail(message)).rejects.toThrow();
    });

    it.each(["firstName", "lastName", "topic", "message"])("escapes HTML in %s", async field => {
        await caller.contact.sendEmail({ ...message, [field]: "<img src=x>" });

        expect(sendMail).toHaveBeenCalledOnce();
        expect(sendMail.mock.calls[0]?.[0].html).not.toContain("<img src=x>");
    });

    it("rejects an invalid email address", async () => {
        await expect(
            caller.contact.sendEmail({ ...message, email: "not-an-email" }),
        ).rejects.toThrow();
        expect(sendMail).not.toHaveBeenCalled();
    });
});
