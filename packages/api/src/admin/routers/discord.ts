import {
    discordEventUpdateInput,
    eventCreateInput,
    eventDiscordIdsSchema,
} from "@repo/api/schemas/event";
import { discordRemoveMemberInput, memberCreateInput } from "@repo/api/schemas/member";
import { createTRPCRouter, protectedProcedure } from "../trpc";

const discordProcedure = protectedProcedure.use(async ({ ctx, path, next }) => {
    const result = await next();

    if (!result.ok && result.error.code === "BAD_REQUEST") {
        await ctx.discord
            .reportError(`${path} rejected\n${result.error.message}`)
            .catch(error => console.warn("Could not report Discord input error", error));
    }
    return result;
});

export const discordRouter = createTRPCRouter({
    newEvent: discordProcedure.input(eventCreateInput).mutation(async ({ ctx, input }) => {
        const id = crypto.randomUUID();
        const published = await ctx.discord.announceEvent({ id, ...input });
        return { eventId: id, ...published };
    }),
    updateEvent: discordProcedure
        .input(discordEventUpdateInput)
        .mutation(async ({ ctx, input }) => {
            return ctx.discord.updateEvent(input.ids, input.event);
        }),
    deleteEvent: discordProcedure.input(eventDiscordIdsSchema).mutation(async ({ ctx, input }) => {
        return ctx.discord.deleteEvent(input);
    }),

    syncMember: discordProcedure.input(memberCreateInput).mutation(async ({ ctx, input }) => {
        return ctx.discord.syncMember({
            discordId: input.discordId ?? "",
            teamKey: input.teamKey,
            roleKey: input.roleKey,
        });
    }),
    removeMember: discordProcedure
        .input(discordRemoveMemberInput)
        .mutation(async ({ ctx, input }) => {
            return ctx.discord.removeMember(input);
        }),
});
