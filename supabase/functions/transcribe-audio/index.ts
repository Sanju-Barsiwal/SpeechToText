import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createClient as createDeepgramClient } from "https://esm.sh/@deepgram/sdk@3.4.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { fileName } = await req.json();

    if (!fileName) {
      throw new Error("No file name provided");
    }

    const deepgramApiKey = Deno.env.get("DEEPGRAM_API_KEY");
    if (!deepgramApiKey) {
      throw new Error("DEEPGRAM_API_KEY is not set");
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !supabaseKey) {
      throw new Error("Supabase configuration missing");
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    // Download the audio file from storage
    const { data: audioData, error: downloadError } = await supabase.storage
      .from("audio-files")
      .download(fileName);

    if (downloadError) {
      console.error("Download error:", downloadError);
      throw new Error(`Failed to download audio: ${downloadError.message}`);
    }

    console.log("Audio file downloaded successfully, size:", audioData.size);

    // Convert blob to buffer for Deepgram
    const audioBuffer = await audioData.arrayBuffer();

    // Initialize Deepgram client
    const deepgram = createDeepgramClient(deepgramApiKey);

    console.log("Transcribing audio with Deepgram...");

    // Call Deepgram API
    const { result, error: deepgramError } = await deepgram.listen.prerecorded.transcribeFile(
      new Uint8Array(audioBuffer),
      {
        model: "nova-2",
        smart_format: true,
        detect_language: true,
        punctuate: true,
        filler_words: true,
        diarize: false,
      }
    );

    if (deepgramError) {
      console.error("Deepgram API error:", deepgramError);
      throw new Error(`Deepgram API error: ${deepgramError.message}`);
    }

    const transcript =
      result?.results?.channels?.[0]?.alternatives?.[0]?.transcript ||
      "No speech detected.";

    console.log("Transcription success:", transcript);

    return new Response(
      JSON.stringify({
        transcription: transcript,
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    console.error("Error in transcribe-audio function:", error);
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : "Unknown error occurred",
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
