import type { MetadataRoute } from "next";
import { SITE_NAME } from "@/lib/site";

// Makes the app installable from the browser (Android: "Install app";
// iPhone and iPad: Share, then "Add to Home Screen"), opening full screen
// with its own icon. Served at /manifest.webmanifest, outside proxy.ts.
//
// The home-screen label is "Paper Trade", not "BrokerLens", because
// brokerlens.in is installable too with the same mark. Opening the app lands
// on the dashboard; signed-out people are sent to sign in first.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: SITE_NAME,
    short_name: "Paper Trade",
    description: "Practise Indian stocks with ₹10 lakh of virtual cash and every broker's real charges.",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: "#fbfbfa",
    theme_color: "#fbfbfa",
    lang: "en-IN",
    dir: "ltr",
    categories: ["finance", "education"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
