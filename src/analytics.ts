// Visit statistics, only in a build that sets PUBLIC_POSTHOG_KEY and PUBLIC_POSTHOG_HOST.
// Pageviews, page-leaves and web vitals; nothing typed or clicked. Everything is bundled:
// the slim entry never fetches code, so `script-src` stays 'self'.
import type { Analytics } from "./build-env";
import posthog from "posthog-js/dist/module.slim.no-external";
import { AnalyticsExtensions } from "posthog-js/dist/extension-bundles";
// Registers the web-vitals callbacks the extension would otherwise download.
import "posthog-js/dist/web-vitals";

/** Called, not run on import: package.json marks this code free of side effects. */
export function startAnalytics(analytics: Analytics): void {
  posthog.init(analytics.key, {
    api_host: analytics.host,
    ui_host: "https://eu.posthog.com",
    defaults: "2026-08-30",
    // No cookie, no localStorage, no sessionStorage: PostHog's server counts visitors.
    cookieless_mode: "always",
    // Nobody is identified: no person profile is ever created.
    person_profiles: "never",
    disable_external_dependency_loading: true,
    __extensionClasses: { webVitalsAutocapture: AnalyticsExtensions.webVitalsAutocapture },
    autocapture: false,
    capture_pageview: true,
    capture_pageleave: true,
    // Timings only. Attribution would name page elements, and its code is not bundled.
    capture_performance: { web_vitals: true, web_vitals_attribution: false, network_timing: false },
    disable_session_recording: true,
    disable_surveys: true,
    advanced_disable_flags: true,
    capture_exceptions: false,
    capture_dead_clicks: false,
    rageclick: false,
  });
}
