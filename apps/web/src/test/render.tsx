import type { AppRouter } from "@repo/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type RenderResult, render } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import type { ReactNode } from "react";
import { api, type RouterInputs, type RouterOutputs } from "@/trpc/react";
import en from "../../i18n/en.json";
import fr from "../../i18n/fr.json";

/** Fakes for the procedures a component calls. Any other call fails */
export type ApiMocks = {
    [R in keyof RouterInputs]?: {
        [P in keyof RouterInputs[R]]?: (
            input: RouterInputs[R][P],
        ) => ProcedureOutput<R, P> | Promise<ProcedureOutput<R, P>>;
    };
};
type ProcedureOutput<R extends keyof RouterInputs, P> = RouterOutputs[R][P &
    keyof RouterOutputs[R]];

/** Answers tRPC calls from `mocks` instead of the network */
const mockLink =
    (mocks: ApiMocks): TRPCLink<AppRouter> =>
    () =>
    ({ op }) =>
        observable(observer => {
            const [router = "", procedure = ""] = op.path.split(".");
            const mock = (mocks as Record<string, Record<string, (input: unknown) => unknown>>)[
                router
            ]?.[procedure];

            (async () => {
                if (!mock) throw new Error(`No mock for ${op.path}`);
                return mock(op.input);
            })().then(
                data => {
                    observer.next({ result: { type: "data", data } });
                    observer.complete();
                },
                error => observer.error(TRPCClientError.from(error)),
            );
        });

interface RenderOptions {
    api?: ApiMocks;
    locale?: "en" | "fr";
    /** Initial query string */
    search?: string;
}

/** Render a component with translations, mocked tRPC and in-memory URL state */
export const renderPage = (
    ui: ReactNode,
    { api: mocks = {}, locale = "en", search = "" }: RenderOptions = {},
): RenderResult & { user: UserEvent; searchParams: () => Record<string, string> } => {
    // Retries would only delay the error state
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const trpcClient = api.createClient({ links: [mockLink(mocks)] });
    let current = new URLSearchParams(search);

    const result = render(
        <NextIntlClientProvider
            locale={locale}
            messages={locale === "en" ? en : fr}
            timeZone="America/Toronto"
        >
            <QueryClientProvider client={queryClient}>
                <api.Provider client={trpcClient} queryClient={queryClient}>
                    <NuqsTestingAdapter
                        hasMemory
                        searchParams={search}
                        onUrlUpdate={update => {
                            current = update.searchParams;
                        }}
                    >
                        {ui}
                    </NuqsTestingAdapter>
                </api.Provider>
            </QueryClientProvider>
        </NextIntlClientProvider>,
    );

    return {
        ...result,
        user: userEvent.setup(),
        searchParams: () => Object.fromEntries(current),
    };
};
