import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/* ============================================================
   DEFAULT VOICE SETTINGS
============================================================ */

const DEFAULTS = {
  voice_gender: "female",
  voice_accent: "american",
  voice_name: "coral",
};

const ALLOWED_GENDERS = new Set([
  "female",
  "male",
]);

const ALLOWED_ACCENTS = new Set([
  "american",
  "uk",
  "dubai",
  "african",
  "nigerian",
  "ghanaian",
]);

const VOICES = {
  female: "coral",
  male: "onyx",
};

/* ============================================================
   AUTHENTICATED USER
============================================================ */

async function resolveUser(supabase, request) {
  try {
    /*
     * First try the Authorization header.
     *
     * The Voice Settings page sends:
     *
     * Authorization: Bearer <supabase-access-token>
     */

    const authorization =
      request.headers.get("authorization") || "";

    const bearer = authorization.startsWith("Bearer ")
      ? authorization.slice(7).trim()
      : "";

    if (bearer) {
      const {
        data,
        error,
      } = await supabase.auth.getUser(bearer);

      if (!error && data?.user) {
        return data.user;
      }
    }

    /*
     * Fall back to the server-side Supabase cookie session.
     */

    const {
      data,
      error,
    } = await supabase.auth.getUser();

    if (error || !data?.user) {
      return null;
    }

    return data.user;
  } catch (error) {
    console.error(
      "[Voice Settings] Authentication failed:",
      error
    );

    return null;
  }
}

/* ============================================================
   BUSINESS LOOKUP
============================================================ */

async function resolveBusiness(
  supabase,
  request,
  requestedBusinessId
) {
  const user = await resolveUser(
    supabase,
    request
  );

  if (!user) {
    return {
      user: null,
      business: null,
      error: "Unauthorized.",
    };
  }

  const cleanBusinessId =
    String(
      requestedBusinessId || ""
    ).trim();

  let business = null;
  let lookupError = null;

  /*
   * IMPORTANT:
   *
   * Do NOT select voice_gender / voice_accent here.
   *
   * Those columns may not exist yet in an older
   * production businesses table.
   *
   * Loading the basic business first prevents the entire
   * Voice Settings page from failing.
   */

  if (cleanBusinessId) {
    const result = await supabase
      .from("businesses")
      .select(
        [
          "id",
          "business_id",
          "user_id",
          "business_name",
          "whatsapp_connected",
          "subscription_plan",
          "subscription_status",
          "subscription_expiry",
        ].join(",")
      )
      .eq(
        "business_id",
        cleanBusinessId
      )
      .maybeSingle();

    business = result.data;
    lookupError = result.error;
  }

  /*
   * If business_id lookup did not find anything,
   * resolve the authenticated user's business.
   *
   * This follows the same business relationship used
   * elsewhere in Sodah.
   */

  if (!business && !lookupError && !cleanBusinessId) {
    const result = await supabase
      .from("businesses")
      .select(
        [
          "id",
          "business_id",
          "user_id",
          "business_name",
          "whatsapp_connected",
          "subscription_plan",
          "subscription_status",
          "subscription_expiry",
        ].join(",")
      )
      .eq(
        "user_id",
        user.id
      )
      .order(
        "created_at",
        {
          ascending: true,
        }
      )
      .limit(1)
      .maybeSingle();

    business = result.data;
    lookupError = result.error;
  }

  /*
   * Supabase query failed.
   */

  if (lookupError) {
    console.error(
      "[Voice Settings] Business lookup failed:",
      lookupError
    );

    return {
      user,
      business: null,
      error:
        lookupError.message ||
        "Unable to load your business.",
    };
  }

  /*
   * No business found.
   */

  if (!business) {
    return {
      user,
      business: null,
      error: "Business not found.",
    };
  }

  /*
   * SECURITY:
   *
   * If the business contains a user_id, make sure it belongs
   * to the authenticated user.
   *
   * Some older Sodah records may not have user_id populated,
   * so only enforce this when the value exists.
   */

  if (
    business.user_id &&
    String(business.user_id) !==
      String(user.id)
  ) {
    console.warn(
      "[Voice Settings] Business ownership mismatch:",
      {
        requestedBusinessId:
          cleanBusinessId,
        businessUserId:
          business.user_id,
        authenticatedUserId:
          user.id,
      }
    );

    return {
      user,
      business: null,
      error: "Business not found.",
    };
  }

  return {
    user,
    business,
    error: null,
  };
}

/* ============================================================
   LOAD OPTIONAL VOICE SETTINGS
============================================================ */

async function loadVoiceSettings(
  supabase,
  business
) {
  /*
   * The basic business record has already loaded.
   *
   * Voice columns are loaded separately so an older database
   * without these columns does not break the page.
   */

  try {
    const {
      data,
      error,
    } = await supabase
      .from("businesses")
      .select(
        "voice_gender,voice_accent,voice_name"
      )
      .eq(
        "id",
        business.id
      )
      .maybeSingle();

    if (!error && data) {
      return {
        voice_gender:
          data.voice_gender ||
          DEFAULTS.voice_gender,

        voice_accent:
          data.voice_accent ||
          DEFAULTS.voice_accent,

        voice_name:
          data.voice_name ||
          VOICES[
            data.voice_gender
          ] ||
          DEFAULTS.voice_name,
      };
    }

    /*
     * The voice columns probably do not exist yet.
     *
     * Do not break the Voice Settings page.
     */

    console.warn(
      "[Voice Settings] Voice columns are unavailable. Using defaults.",
      error?.message || ""
    );

    return {
      ...DEFAULTS,
    };
  } catch (error) {
    console.warn(
      "[Voice Settings] Optional voice settings lookup failed:",
      error?.message || error
    );

    return {
      ...DEFAULTS,
    };
  }
}

/* ============================================================
   SUBSCRIPTION ACCESS
============================================================ */

function normalizePlan(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function getVoiceAccess(business) {
  const plan = normalizePlan(business?.subscription_plan);
  const status = String(business?.subscription_status || "")
    .trim()
    .toLowerCase();
  const expiryValue = business?.subscription_expiry;
  const expiryTime = expiryValue ? new Date(expiryValue).getTime() : null;
  const expiryValid = expiryTime === null || Number.isFinite(expiryTime);
  const notExpired = expiryTime === null || (Number.isFinite(expiryTime) && expiryTime > Date.now());
  // The Voice Settings page advertises customization on Business and Pro.
  // Keep the server-side rule aligned with that UI so Pro customers are not
  // incorrectly rejected by the API.
  const isEligiblePlan = plan === "business" || plan === "pro";
  const isActive = status === "active";
  const allowed = isEligiblePlan && isActive && expiryValid && notExpired;

  let reason = null;
  if (!isEligiblePlan) reason = "VOICE_PLAN_REQUIRED";
  else if (!isActive) reason = "SUBSCRIPTION_INACTIVE";
  else if (!expiryValid || !notExpired) reason = "SUBSCRIPTION_EXPIRED";

  return {
    allowed,
    reason,
    plan: business?.subscription_plan || "free_trial",
    status: business?.subscription_status || "inactive",
    expiry: expiryValue || null,
  };
}

/* ============================================================
   NORMALIZE SETTINGS
============================================================ */

function normalizeSettings(settings = {}) {
  const gender =
    ALLOWED_GENDERS.has(
      settings.voice_gender
    )
      ? settings.voice_gender
      : DEFAULTS.voice_gender;

  const rawAccent = String(settings.voice_accent || "").trim().toLowerCase();
  const normalizedAccent =
    rawAccent === "british" ||
    rawAccent === "uk / british" ||
    rawAccent === "uk/british"
      ? "uk"
      : rawAccent;

  const accent =
    ALLOWED_ACCENTS.has(normalizedAccent)
      ? normalizedAccent
      : DEFAULTS.voice_accent;

  return {
    voice_gender: gender,

    voice_accent: accent,

    voice_name:
      settings.voice_name ||
      VOICES[gender] ||
      DEFAULTS.voice_name,
  };
}

/* ============================================================
   UNAUTHORIZED RESPONSE
============================================================ */

function unauthorizedResponse() {
  return NextResponse.json(
    {
      success: false,
      code: "AUTH_REQUIRED",
      error:
        "Your session could not be verified. Please sign in again.",
    },
    {
      status: 401,
    }
  );
}

/* ============================================================
   GET VOICE SETTINGS
============================================================ */

export async function GET(request) {
  try {
    const supabase =
      await createClient();

    const requestedBusinessId =
      new URL(request.url)
        .searchParams
        .get("businessId")
        ?.trim() || "";

    const {
      business,
      error,
    } = await resolveBusiness(
      supabase,
      request,
      requestedBusinessId
    );

    if (error) {
      if (
        error ===
        "Unauthorized."
      ) {
        return unauthorizedResponse();
      }

      return NextResponse.json(
        {
          success: false,
          error,
        },
        {
          status:
            error ===
            "Business not found."
              ? 404
              : 500,
        }
      );
    }

    /*
     * WhatsApp connection status is available from the core
     * businesses columns.
     */

    const whatsappConnected =
      business.whatsapp_connected === true;

    /*
     * Voice settings are optional.
     */

    const rawSettings =
      await loadVoiceSettings(
        supabase,
        business
      );

    const settings =
      normalizeSettings(
        rawSettings
      );

    return NextResponse.json(
      {
        success: true,

        businessId:
          business.business_id,

        businessName:
          business.business_name ||
          "Your Business",

        whatsappConnected,

        subscription: getVoiceAccess(business),

        settings,
      },
      {
        headers: {
          "Cache-Control":
            "no-store, no-cache, must-revalidate",
          Pragma: "no-cache",
        },
      }
    );
  } catch (error) {
    console.error(
      "[Voice Settings] GET failed:",
      error
    );

    return NextResponse.json(
      {
        success: false,
        error:
          error?.message ||
          "Unable to load voice settings.",
      },
      {
        status: 500,
      }
    );
  }
}


/* ============================================================
   AUTHENTICATED VOICE PREVIEW
   Uses the same OpenAI TTS model, voice mapping, accent prompt,
   speed and output format as voice(1).js WhatsApp synthesis.
============================================================ */
export async function POST(request) {
  try {
    const supabase = await createClient();
    const body = await request.json().catch(() => ({}));
    const { business, error } = await resolveBusiness(
      supabase,
      request,
      String(body.businessId || "").trim()
    );

    if (error) {
      if (error === "Unauthorized.") return unauthorizedResponse();
      return NextResponse.json({ success: false, error }, { status: error === "Business not found." ? 404 : 500 });
    }

    if (business.whatsapp_connected !== true) {
      return NextResponse.json({ success: false, error: "Connect WhatsApp before previewing the selected business voice." }, { status: 409 });
    }

    const access = getVoiceAccess(business);
    if (!access.allowed) {
      return NextResponse.json({ success: false, code: access.reason, error: "Voice preview is available on an active Business or Pro plan." }, { status: 403 });
    }

    const settings = normalizeSettings(await loadVoiceSettings(supabase, business));
    const gender = ALLOWED_GENDERS.has(body.voice_gender) ? body.voice_gender : settings.voice_gender;
    const accent = ALLOWED_ACCENTS.has(body.voice_accent) ? body.voice_accent : settings.voice_accent;
    const voice = VOICES[gender] || VOICES.female;
    const apiKey = process.env.OPENAI_API_KEY;
    const model = process.env.OPENAI_TTS_MODEL || "gpt-4o-mini-tts";
    const format = process.env.OPENAI_TTS_FORMAT || "mp3";
    if (!apiKey) return NextResponse.json({ success: false, error: "OPENAI_API_KEY is not configured." }, { status: 500 });
    if (!/gpt-4o-mini-tts/i.test(model)) return NextResponse.json({ success: false, error: "Set OPENAI_TTS_MODEL=gpt-4o-mini-tts to use the same accent instructions as WhatsApp." }, { status: 500 });

    const input = "Hello! Welcome to Sodah. How can I help you today? I can answer questions, share our products and promotions, and help you book an appointment.";
    const accentInstructions = {
      american: "Accent target: General American English, not a generic international accent. Use recognizably American vowel quality, rhotic R sounds, American T-flapping where natural, and American stress and reductions in ordinary connected speech. Use the rhythm and intonation of a friendly American receptionist speaking spontaneously to one customer. Keep the accent consistent from the first word to the last; do not drift into British, Australian, Irish, Nigerian, Ghanaian, or other English varieties. Do not exaggerate or parody the accent.",
      uk: "Accent target: contemporary standard Southern British English (modern RP/standard British), not American English and not a theatrical old-fashioned British voice. Use non-rhotic pronunciation in ordinary words, British vowel qualities, British consonant patterns, and natural British stress, linking and intonation. Keep the accent recognizably British throughout; do not drift into American, Scottish, Irish, Australian, Nigerian, or Ghanaian pronunciation. Sound like a real, relaxed British professional, never a caricature.",
      dubai: "Accent target: professional English commonly heard in Dubai and the UAE, with a subtle, natural Gulf-region influence and internationally clear pronunciation. Use measured, crisp articulation and the conversational rhythm of a multilingual UAE-based professional; do not imitate Arabic words or insert Arabic phrases unless they are in the text. Do not sound like a stereotyped accent, and do not default to strongly American or strongly British regional pronunciation. Keep this UAE/Dubai English character consistent throughout the reply.",
      nigerian: "Accent target: recognizably Nigerian English, not a generic African or British accent. Use natural Nigerian English rhythm, syllable timing, stress and vowel/consonant patterns, with the confident conversational flow of a Nigerian professional speaking to a customer. Keep the pronunciation clear and authentic without caricature, overstatement, or forced slang; do not add Nigerian expressions that are not in the supplied text. Do not drift into American, British, Ghanaian, or generic international pronunciation.",
      ghanaian: "Accent target: recognizably Ghanaian English, distinct from Nigerian English and generic international English. Use natural Ghanaian English rhythm, stress, vowel/consonant patterns and calm conversational flow, like a Ghanaian professional speaking directly to a customer. Keep the accent authentic and easy to understand without caricature, exaggerated syllables, or forced slang; do not add expressions absent from the supplied text. Do not drift into American, British, Nigerian, or generic international pronunciation.",
      african: "Accent target: natural pan-African international English, with a clearly African English cadence but without pretending that all African accents are identical. Use warm, steady, conversational rhythm and clear pronunciation; avoid a strongly American or British default. Do not imitate a specific country unless the selected accent is Nigerian or Ghanaian; do not caricature or exaggerate any accent. Keep the chosen broad African English character consistent throughout."
    };
    const instructions = [
      "Deliver this as spontaneous, one-to-one human conversation, not as text being read aloud.",
      "Sound warm, grounded, attentive, emotionally natural and quietly confident, like an experienced receptionist responding to a real customer on WhatsApp.",
      "Use fluid connected speech, natural contractions where the written words already allow them, subtle phrase-level pauses, and varied sentence rhythm.",
      "Allow natural pitch movement and emphasis to follow the meaning; avoid a repeated sing-song pattern, flat cadence, or identical intonation on every sentence.",
      "Use a comfortable everyday speaking pace with slight natural variation. Do not slow every word down, over-enunciate, or add theatrical breaths.",
      "Questions should sound genuinely curious; statements should land naturally. Match the emotional tone to the meaning rather than sounding permanently cheerful.",
      "Keep the performance understated and believable: no announcer voice, audiobook delivery, sales performance, exaggerated enthusiasm, artificial smiling voice, or call-centre sing-song.",
      "Keep the selected voice character and requested accent consistent for the entire clip.",
      "Speak only the supplied words. Do not add a greeting, filler, explanation, sound effect, or extra sentence.",
      "Speak the supplied text in English. Preserve the exact wording and do not translate or add words.",
      gender === "male" ? "Use a polished, natural adult male speaking voice." : "Use a polished, natural adult female speaking voice.",
      accentInstructions[accent]
    ].join(" ");

    const tts = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, voice, input, response_format: format, speed: 0.98, instructions })
    });
    if (!tts.ok) {
      const raw = await tts.text();
      let data = {}; try { data = raw ? JSON.parse(raw) : {}; } catch {}
      throw new Error(data?.error?.message || `Voice preview failed with status ${tts.status}.`);
    }
    const audio = await tts.arrayBuffer();
    if (!audio.byteLength) throw new Error("Voice preview returned an empty audio file.");
    const mime = format === "wav" ? "audio/wav" : format === "opus" ? "audio/opus" : format === "aac" ? "audio/aac" : format === "flac" ? "audio/flac" : "audio/mpeg";
    return new Response(audio, { status: 200, headers: { "Content-Type": mime, "Content-Length": String(audio.byteLength), "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[Voice Settings] Preview failed:", error);
    return NextResponse.json({ success: false, error: error?.message || "Unable to generate voice preview." }, { status: 500 });
  }
}

/* ============================================================
   PATCH VOICE SETTINGS
============================================================ */

export async function PATCH(request) {
  try {
    const supabase =
      await createClient();

    const body =
      await request
        .json()
        .catch(() => ({}));

    const requestedBusinessId =
      String(
        body.businessId || ""
      ).trim();

    const {
      business,
      error,
    } = await resolveBusiness(
      supabase,
      request,
      requestedBusinessId
    );

    if (error) {
      if (
        error ===
        "Unauthorized."
      ) {
        return unauthorizedResponse();
      }

      return NextResponse.json(
        {
          success: false,
          error,
        },
        {
          status:
            error ===
            "Business not found."
              ? 404
              : 500,
        }
      );
    }

    /*
     * Voice selection is restricted to an active Business or Pro plan.
     * This check is server-side and cannot be bypassed by the UI.
     */

    const voiceAccess = getVoiceAccess(business);

    if (!voiceAccess.allowed) {
      const isExpired = voiceAccess.reason === "SUBSCRIPTION_EXPIRED";
      return NextResponse.json(
        {
          success: false,
          code: voiceAccess.reason,
          subscription: voiceAccess,
          error: isExpired
            ? "Your subscription has expired. Renew your Business plan to change voice settings."
            : voiceAccess.reason === "SUBSCRIPTION_INACTIVE"
              ? "Your subscription is not active. Activate your Business plan to change voice settings."
              : "Voice customization is available only on an active Business or Pro plan. Please upgrade your plan.",
        },
        { status: 403 }
      );
    }

    /*
     * WhatsApp must also be connected before voice settings can be saved.
     */

    const whatsappConnected =
      business.whatsapp_connected === true;

    if (!whatsappConnected) {
      return NextResponse.json(
        {
          success: false,
          code:
            "WHATSAPP_NOT_CONNECTED",
          error:
            "Connect WhatsApp first before changing voice settings.",
        },
        {
          status: 409,
        }
      );
    }

    /* --------------------------------------------------------
       VALIDATE GENDER
    -------------------------------------------------------- */

    const gender =
      String(
        body.voice_gender || ""
      )
        .trim()
        .toLowerCase();

    if (
      !ALLOWED_GENDERS.has(
        gender
      )
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Invalid voice gender.",
        },
        {
          status: 400,
        }
      );
    }

    /* --------------------------------------------------------
       VALIDATE ACCENT
    -------------------------------------------------------- */

    const requestedAccent =
      String(
        body.voice_accent || ""
      )
        .trim()
        .toLowerCase();

    const accent =
      requestedAccent === "british" ||
      requestedAccent === "uk / british" ||
      requestedAccent === "uk/british"
        ? "uk"
        : requestedAccent;

    if (
      !ALLOWED_ACCENTS.has(
        accent
      )
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Invalid voice accent.",
        },
        {
          status: 400,
        }
      );
    }

    const voiceName =
      VOICES[gender];

    /* --------------------------------------------------------
       SAVE
    -------------------------------------------------------- */

    const {
      data,
      error: updateError,
    } = await supabase
      .from("businesses")
      .update({
        voice_gender:
          gender,

        voice_accent:
          accent,

        voice_name:
          voiceName,

        updated_at:
          new Date().toISOString(),
      })
      .eq(
        "id",
        business.id
      )
      .select(
        [
          "business_id",
          "whatsapp_connected",
          "voice_gender",
          "voice_accent",
          "voice_name",
        ].join(",")
      )
      .single();

    if (updateError) {
      console.error(
        "[Voice Settings] Update failed:",
        updateError
      );

      return NextResponse.json(
        {
          success: false,

          code:
            "VOICE_COLUMNS_REQUIRED",

          error:
            "The Voice Settings database fields are not installed yet. Run the supplied Supabase voice-settings migration.",
        },
        {
          status: 500,
        }
      );
    }

    return NextResponse.json(
      {
        success: true,

        businessId:
          data.business_id,

        whatsappConnected:
          data.whatsapp_connected ===
          true,

        subscription: voiceAccess,

        settings:
          normalizeSettings(
            data
          ),
      }
    );
  } catch (error) {
    console.error(
      "[Voice Settings] PATCH failed:",
      error
    );

    return NextResponse.json(
      {
        success: false,
        error:
          error?.message ||
          "Unable to save voice settings.",
      },
      {
        status: 500,
      }
    );
  }
}