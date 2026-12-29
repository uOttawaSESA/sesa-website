import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiMocks, renderPage } from "@/test/render";
import en from "../../../../../i18n/en.json";
import ContactForm from "./ContactForm";

const t = en.contact_us;

const push = vi.hoisted(() => vi.fn());
vi.mock("@/i18n/navigation", () => ({ Link: "a", useRouter: () => ({ push }) }));

// Stands in for Google's widget
vi.mock("react-google-recaptcha", () => ({
    default: ({ onChange }: { onChange: (token: string | null) => void }) => (
        <>
            <button type="button" onClick={() => onChange("token")}>
                Solve reCAPTCHA
            </button>
            <button type="button" onClick={() => onChange(null)}>
                Expire reCAPTCHA
            </button>
        </>
    ),
}));

const sendEmail = vi.fn<NonNullable<NonNullable<ApiMocks["contact"]>["sendEmail"]>>();

beforeEach(() => void sendEmail.mockResolvedValue({ success: true }));
afterEach(() => void vi.resetAllMocks());

const renderForm = () => renderPage(<ContactForm />, { api: { contact: { sendEmail } } });
type User = ReturnType<typeof renderForm>["user"];

const fillIn = async (user: User) => {
    await user.type(screen.getByPlaceholderText(t.form_firstname), "Ada");
    await user.type(screen.getByPlaceholderText(t.form_lastname), "Lovelace");
    await user.type(screen.getByPlaceholderText(t.form_email), "ada@example.com");
    await user.type(screen.getByPlaceholderText(t.form_body_placeholder), "Hello!");
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: t.topic_partnership }));
};
const click = (user: User, name: string) => user.click(screen.getByRole("button", { name }));

describe("ContactForm", () => {
    it("sends the message, then goes to the thank you page", async () => {
        const { user } = renderForm();
        await fillIn(user);
        await click(user, "Solve reCAPTCHA");
        await click(user, t.send_message);

        await vi.waitFor(() => expect(push).toHaveBeenCalledWith("/thank_you"));
        expect(sendEmail).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                firstName: "Ada",
                lastName: "Lovelace",
                email: "ada@example.com",
                topic: expect.stringMatching(/partnership/i),
                message: "Hello!",
                recaptchaToken: "token",
            }),
        );
    });

    it.each([
        ["missing name", t.form_firstname, "", "Ada"],
        ["invalid email", t.form_email, "not-an-email", "ada@example.com"],
    ])("shows an error until fixed: %s", async (_, placeholder, invalid, valid) => {
        const { user } = renderForm();
        const field = screen.getByPlaceholderText(placeholder);

        await user.type(field, invalid || "A");
        if (!invalid) await user.clear(field);
        await user.tab();
        expect(await screen.findByRole("alert")).toBeVisible();

        await user.clear(field);
        await user.type(field, valid);
        await vi.waitFor(() => expect(field).toBeValid());
    });

    it("does not submit an invalid form", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const { user } = renderForm();
        await fillIn(user);
        await click(user, "Solve reCAPTCHA");
        const email = screen.getByPlaceholderText(t.form_email);
        await user.clear(email);
        // The browser accepts this address, so only our own validation can reject it
        await user.type(email, "ada@example");
        await click(user, t.send_message);

        // Only the corrected form is sent
        await user.clear(email);
        await user.type(email, "ada@example.com");
        await click(user, t.send_message);
        await vi.waitFor(() => expect(push).toHaveBeenCalled());
        expect(sendEmail).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ email: "ada@example.com" }),
        );
    });

    it("does not submit without a reCAPTCHA token", async () => {
        const { user } = renderForm();
        await fillIn(user);
        await click(user, t.send_message);
        await click(user, "Solve reCAPTCHA");
        await click(user, "Expire reCAPTCHA");
        await click(user, t.send_message);
        expect(sendEmail).not.toHaveBeenCalled();

        // The token was all that was missing
        await click(user, "Solve reCAPTCHA");
        await click(user, t.send_message);
        await vi.waitFor(() => expect(sendEmail).toHaveBeenCalledOnce());
    });

    it("stays on the page when sending fails", async () => {
        sendEmail.mockRejectedValue(new Error("reCAPTCHA failed"));
        const { user } = renderForm();
        await fillIn(user);
        await click(user, "Solve reCAPTCHA");
        await click(user, t.send_message);

        await vi.waitFor(() => expect(sendEmail).toHaveBeenCalledOnce());
        expect(await screen.findByRole("button", { name: t.send_message })).toBeEnabled();
        expect(push).not.toHaveBeenCalled();
    });
});
