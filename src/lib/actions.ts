import { createServerFn } from "@tanstack/react-start";

// In-memory store for 24-hour duplicate lead prevention
// Maps phone number → timestamp of last submission
const recentLeads = new Map<string, number>();
const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000; // 24 hours in ms

function cleanExpiredLeads() {
  const now = Date.now();
  for (const [phone, timestamp] of recentLeads) {
    if (now - timestamp > TWENTY_FOUR_HOURS) {
      recentLeads.delete(phone);
    }
  }
}

export const submitLead = createServerFn({ method: "POST" })
  .inputValidator((data: {
    name: string;
    phone: string;
    city: string;
    selectedSymptoms: string[];
    submittedAt: string;
    source: string;
  }) => data)
  .handler(async ({ data }) => {
    // 0. Check for duplicate submission within 24 hours (fast local check)
    const phone = data.phone.trim();
    cleanExpiredLeads();

    const lastSubmission = recentLeads.get(phone);
    if (lastSubmission) {
      const elapsed = Date.now() - lastSubmission;
      if (elapsed < TWENTY_FOUR_HOURS) {
        return {
          success: false,
          duplicate: true,
          message: "you already submitted the form our representative will call you in a while.",
        };
      }
    }

    // 1. Send to Google Sheets Webhook and check for duplicate there
    let GOOGLE_SHEET_WEBHOOK = process.env.GOOGLE_SHEET_WEBHOOK;

    if (!GOOGLE_SHEET_WEBHOOK) {
      try {
        const vinxiHttp = "vinxi/http";
        const { getEvent } = await import(vinxiHttp);
        const event = getEvent();
        const cfEnv = (event?.context as any)?.cloudflare?.env;
        if (cfEnv?.GOOGLE_SHEET_WEBHOOK) {
          GOOGLE_SHEET_WEBHOOK = cfEnv.GOOGLE_SHEET_WEBHOOK;
        }
      } catch (e) {
        // Ignore
      }
    }

    if (!GOOGLE_SHEET_WEBHOOK) {
      try {
        const cfWorkersModule = "cloudflare:workers";
        const cfWorkers = await import(cfWorkersModule);
        if (cfWorkers?.env && (cfWorkers.env as any).GOOGLE_SHEET_WEBHOOK) {
          GOOGLE_SHEET_WEBHOOK = (cfWorkers.env as any).GOOGLE_SHEET_WEBHOOK;
        }
      } catch (e) {
        // Ignore
      }
    }

    if (GOOGLE_SHEET_WEBHOOK) {
      try {
        const response = await fetch(GOOGLE_SHEET_WEBHOOK, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: data.name,
            phone: data.phone,
            city: data.city,
            selectedSymptoms: data.selectedSymptoms.join(", "),
            submittedAt: data.submittedAt,
            source: data.source,
          }),
        });

        const resData: any = await response.json();
        if (resData && (resData.status === "duplicate" || resData.duplicate)) {
          console.log(`[DUPLICATE SHEETS] Phone ${phone} detected as duplicate by Google Sheets Webhook`);
          return {
            success: false,
            duplicate: true,
            message: "you already submitted the form our representative will call you in a while.",
          };
        }
      } catch (error) {
        console.error("Error sending to Google Sheet:", error);
      }
    } else {
      console.warn("GOOGLE_SHEET_WEBHOOK is not set in any environment");
    }

    // Mark this phone as submitted NOW locally
    recentLeads.set(phone, Date.now());

    return { success: true, duplicate: false, message: "" };
  });
