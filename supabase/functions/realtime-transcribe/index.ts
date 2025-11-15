import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

serve(async (req) => {
  const { headers } = req;
  const upgradeHeader = headers.get("upgrade") || "";

  if (upgradeHeader.toLowerCase() !== "websocket") {
    return new Response("Expected WebSocket connection", { status: 400 });
  }

  const deepgramApiKey = Deno.env.get("DEEPGRAM_API_KEY");
  if (!deepgramApiKey) {
    return new Response("DEEPGRAM_API_KEY not configured", { status: 500 });
  }

  const { socket: clientSocket, response } = Deno.upgradeWebSocket(req);
  
  let deepgramSocket: WebSocket | null = null;
  let isConnected = false;

  clientSocket.onopen = () => {
    console.log("Client connected");
    
    // Connect to Deepgram streaming API
    const deepgramUrl = "wss://api.deepgram.com/v1/listen?" + new URLSearchParams({
      model: "nova-2",
      smart_format: "true",
      language: "en",
      encoding: "linear16",
      sample_rate: "16000",
      channels: "1",
      punctuate: "true",
      interim_results: "true",
    });

    deepgramSocket = new WebSocket(deepgramUrl, {
      headers: {
        Authorization: `Token ${deepgramApiKey}`,
      },
    });

    deepgramSocket.onopen = () => {
      console.log("Connected to Deepgram");
      isConnected = true;
      clientSocket.send(JSON.stringify({ type: "connected" }));
    };

    deepgramSocket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        console.log("Deepgram response:", data);
        
        // Forward transcription to client
        if (data.channel?.alternatives?.[0]?.transcript) {
          const transcript = data.channel.alternatives[0].transcript;
          const isFinal = data.is_final || false;
          
          clientSocket.send(JSON.stringify({
            type: "transcript",
            transcript,
            isFinal,
          }));
        }
      } catch (error) {
        console.error("Error parsing Deepgram response:", error);
      }
    };

    deepgramSocket.onerror = (error) => {
      console.error("Deepgram error:", error);
      clientSocket.send(JSON.stringify({ 
        type: "error", 
        message: "Deepgram connection error" 
      }));
    };

    deepgramSocket.onclose = () => {
      console.log("Deepgram connection closed");
      isConnected = false;
    };
  };

  clientSocket.onmessage = (event) => {
    if (!deepgramSocket || !isConnected) {
      console.error("Deepgram not connected");
      return;
    }

    try {
      const data = JSON.parse(event.data);
      
      if (data.type === "audio") {
        // Convert base64 audio to binary and send to Deepgram
        const binaryString = atob(data.audio);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
          bytes[i] = binaryString.charCodeAt(i);
        }
        deepgramSocket.send(bytes);
      } else if (data.type === "stop") {
        // Send close message to Deepgram
        if (deepgramSocket) {
          deepgramSocket.send(JSON.stringify({ type: "CloseStream" }));
        }
      }
    } catch (error) {
      console.error("Error processing client message:", error);
    }
  };

  clientSocket.onclose = () => {
    console.log("Client disconnected");
    if (deepgramSocket) {
      deepgramSocket.close();
    }
  };

  clientSocket.onerror = (error) => {
    console.error("Client socket error:", error);
    if (deepgramSocket) {
      deepgramSocket.close();
    }
  };

  return response;
});
