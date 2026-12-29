"use client";
import type { LocalizedEvent } from "@repo/db/types";
import Image from "next/image";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import Star from "@/components/decorations/star";
import Pagination from "@/components/Pagination";
import { api } from "@/trpc/react";
import EventFilters from "./EventFilters";
import EventsList from "./EventsList";
import Header from "./Header";

const EventSection = () => {
    const t = useTranslations("events");
    const locale = useLocale() as "en" | "fr";

    const { isPending, error, data } = api.event.getAll.useQuery({ locale });

    const [isMobile, setIsMobile] = useState(false);
    const [currentPage, setCurrentPage] = useState(1);
    const [typeFilter, setTypeFilter] = useState("all");
    const [timeFilter, setTimeFilter] = useState<string | undefined>();

    const today = useMemo(() => new Date(), []);

    /**
     * An argument that can be passed to {@link Array#filter} to exclude events by type.
     */
    const typeFilterPredicate = useCallback(
        (event: LocalizedEvent) => {
            if (typeFilter === "all") return true;
            return event.type === typeFilter;
        },
        [typeFilter],
    );

    /**
     * An argument that can be passed to {@link Array#filter} to exclude events by time.
     */
    const timeFilterPredicate = useCallback(
        (event: LocalizedEvent) => {
            switch (timeFilter) {
                case "past":
                    return event.startTime < today;
                case "today":
                    return (
                        event.startTime.getDate() === today.getDate() &&
                        event.startTime.getMonth() === today.getMonth() &&
                        event.startTime.getFullYear() === today.getFullYear()
                    );
                case "upcoming":
                    return event.startTime > today;
                default:
                    return true;
            }
        },
        [timeFilter, today],
    );

    /** A filtered copy of the available events. */
    const filteredEvents = useMemo(() => {
        if (!data) return [];
        return data.filter(typeFilterPredicate).filter(timeFilterPredicate);
    }, [data, typeFilterPredicate, timeFilterPredicate]);

    // Check if device is mobile
    useEffect(() => {
        const checkIsMobile = () => {
            setIsMobile(window.innerWidth < 768); // md breakpoint
        };

        // Check on mount
        checkIsMobile();

        // Add event listener for window resize
        window.addEventListener("resize", checkIsMobile);

        // Cleanup
        return () => window.removeEventListener("resize", checkIsMobile);
    }, []);

    /** If there is some form of issue with the page, this will be the element to display. */
    const errorElement = useMemo(() => {
        if (isPending) {
            return <p className="z-3">{t("query_state.pending")}</p>;
        } else if (error) {
            return (
                <>
                    <p>{t("query_state.error")}</p>
                    <details className="text-xl">
                        <summary>{t("query_state.error_details")}</summary>
                        <pre className="font-mono">{error.message}</pre>
                    </details>
                </>
            );
        } else if (filteredEvents.length === 0) {
            return <p>{t("query_state.no_results")}</p>;
        }
    }, [isPending, error, filteredEvents.length, t]);

    const eventsPerPage = isMobile ? 1 : 3;

    const indexOfLastEvent = currentPage * eventsPerPage;
    const indexOfFirstEvent = indexOfLastEvent - eventsPerPage;
    const currentEvents = filteredEvents.slice(indexOfFirstEvent, indexOfLastEvent);

    const totalPages = Math.ceil(filteredEvents.length / eventsPerPage);

    return (
        <div className="relative flex flex-col justify-center">
            <Header />
            <EventFilters
                onFilterChange={filter => {
                    setTypeFilter(filter);
                    setCurrentPage(1);
                }}
                onTimeFilterChange={filter => {
                    setTimeFilter(filter);
                    setCurrentPage(1);
                }}
            />
            <div className="pointer-events-none select-none">
                <Image
                    src="/decoration/floor-grid.svg"
                    className="fade-from-bottom-bg absolute bottom-48 left-1/2 z-0 -translate-x-1/2 transform md:-bottom-16"
                    width={1200}
                    height={430}
                    alt=""
                />

                <Star
                    variant="star"
                    className="right-56 -bottom-36 md:right-40 md:-bottom-20"
                    delay={1}
                />
                <Star
                    variant="star-faded"
                    className="right-36 -bottom-24 rotate-30 transform md:block"
                    delay={0.5}
                />
            </div>

            {errorElement ? (
                <div className="z-10 mt-10 flex h-[calc(100vh-200px)] items-start justify-center md:items-center">
                    <div className="flex h-[60%] w-full max-w-7xl flex-col items-center justify-center gap-9 rounded-none border-2 border-blueviolet-100/70 p-20 text-center font-heading text-2xl text-white backdrop-blur-lg md:h-[85%]">
                        <Image
                            src="/icons/calendar-empty.svg"
                            alt="Coming Soon Icon"
                            width={64}
                            height={64}
                            className="opacity-80"
                        />
                        {errorElement}
                    </div>
                </div>
            ) : (
                <div className="z-10">
                    <EventsList events={currentEvents} />

                    {filteredEvents.length > eventsPerPage && (
                        <div className="mt-4 mb-8 flex px-8">
                            <Pagination
                                currentPage={currentPage}
                                totalPages={totalPages}
                                onPageChange={setCurrentPage}
                            />
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default EventSection;
