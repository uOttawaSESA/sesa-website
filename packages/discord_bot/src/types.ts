import * as z from "zod";

export const MemberSchema = z.object({
    discordId: z.string().regex(/^\d{17,20}$/),
    teamKey: z.enum([
        "codirectors",
        "partnerships",
        "logistics",
        "communications",
        "development",
        "academics",
        "advisors",
    ]),
    roleKey: z.enum(["lead", "member"]),
});
export type Member = z.infer<typeof MemberSchema>;

export const EventSchema = z
    .object({
        eventId: z.string().uuid(),
        titleEn: z.string().trim().min(1).max(100),
        titleFr: z.string().trim().min(1).max(100),
        descriptionEn: z.string().max(3600),
        descriptionFr: z.string().max(3600),
        location: z.string().trim().min(1).max(100),
        registrationUrl: z.url().nullable().optional(),
        startTime: z.coerce.date(),
        endTime: z.coerce.date(),
        imageUrl: z.url(),
        type: z.string().trim().min(1).max(100),
        ping: z
            .discriminatedUnion("type", [
                z.object({ type: z.literal("everyone") }),
                z.object({
                    type: z.literal("role"),
                    roleId: z.string().regex(/^\d{17,20}$/),
                }),
            ])
            .default({ type: "everyone" }),
    })
    .refine(event => event.endTime > event.startTime, {
        message: "Event endTime must be after startTime",
        path: ["endTime"],
    })
    .refine(event => event.descriptionEn.length + event.descriptionFr.length <= 5000, {
        message: "Combined bilingual event description exceeds the supported embed limit",
        path: ["descriptionFr"],
    });
export type Event = z.infer<typeof EventSchema>;

export const LogSchema = z.object({
    action: z.string().trim().min(1).max(200),
    user: z.string().trim().min(1).max(200),
    timestamp: z.coerce.date(),
    details: z.record(z.string(), z.unknown()).optional(),
});
export type Log = z.infer<typeof LogSchema>;
