import {
    discordEventUpdateInput,
    eventCreateInput,
    eventDiscordIdsSchema,
} from "@repo/api/schemas/event";
import { discordRemoveMemberInput, memberCreateInput } from "@repo/api/schemas/member";
import { createTRPCRouter, protectedProcedure } from "../trpc";

export const discordRouter = createTRPCRouter({
    newEvent: protectedProcedure.input(eventCreateInput).mutation(async ({ ctx, input }) => {
        const id = crypto.randomUUID();
        const published = await ctx.discord.announceEvent({ id, ...input });
        return { eventId: id, ...published };
    }),
    updateEvent: protectedProcedure
        .input(discordEventUpdateInput)
        .mutation(async ({ ctx, input }) => {
            return ctx.discord.updateEvent(input.ids, input.event);
        }),
    deleteEvent: protectedProcedure
        .input(eventDiscordIdsSchema)
        .mutation(async ({ ctx, input }) => {
            return ctx.discord.deleteEvent(input);
        }),

    syncMember: protectedProcedure.input(memberCreateInput).mutation(async ({ ctx, input }) => {
        return ctx.discord.syncMember({
            discordId: input.discordId ?? "",
            teamKey: input.teamKey,
            roleKey: input.roleKey,
        });
    }),
    removeMember: protectedProcedure
        .input(discordRemoveMemberInput)
        .mutation(async ({ ctx, input }) => {
            return ctx.discord.removeMember(input);
        }),
});
