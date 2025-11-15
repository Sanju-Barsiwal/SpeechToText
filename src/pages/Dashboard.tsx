import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import {
  Mic,
  Upload,
  LogOut,
  Copy,
  CheckCircle,
  StopCircle,
  FileText,
  Download,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import heroBackground from "@/assets/hero-background.jpg";

const Dashboard = () => {
  const navigate = useNavigate();
  const [user, setUser] = useState<any>(null);
  const [recording, setRecording] = useState(false);
  const [mediaRecorder, setMediaRecorder] = useState<MediaRecorder | null>(null);
  const [audioURL, setAudioURL] = useState<string | null>(null);
  const [transcription, setTranscription] = useState("");
  const [interimTranscription, setInterimTranscription] = useState("");
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isRealtime, setIsRealtime] = useState(true);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number>(0);
  const wsRef = useRef<WebSocket | null>(null);
  const audioProcessorRef = useRef<ScriptProcessorNode | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) {
        setUser(session.user);
      } else {
        navigate("/login");
      }
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_, session) => {
      if (session?.user) {
        setUser(session.user);
      } else {
        navigate("/login");
      }
    });

    return () => {
      subscription.unsubscribe();
      // Clean up WebSocket on unmount
      if (wsRef.current) {
        wsRef.current.close();
      }
    };
  }, [navigate]);

  const drawWave = () => {
    const analyser = analyserRef.current;
    const canvas = canvasRef.current;
    if (!analyser || !canvas) return;
    
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(300, Math.floor(rect.width * dpr));
    canvas.height = Math.max(120, Math.floor(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const W = rect.width;
    const H = rect.height;

    analyser.fftSize = 2048;
    const bufferLength = analyser.fftSize;
    const dataArray = new Uint8Array(bufferLength);

    const draw = () => {
      analyser.getByteTimeDomainData(dataArray);

      ctx.fillStyle = "rgba(0,0,0,0.1)";
      ctx.fillRect(0, 0, W, H);

      const gradient = ctx.createLinearGradient(0, 0, W, 0);
      gradient.addColorStop(0, "rgb(6, 182, 212)");
      gradient.addColorStop(0.5, "rgb(124, 58, 237)");
      gradient.addColorStop(1, "rgb(14, 165, 233)");

      ctx.lineWidth = 2.5;
      ctx.strokeStyle = gradient;
      ctx.beginPath();

      const sliceWidth = W / bufferLength;
      let x = 0;

      for (let i = 0; i < bufferLength; i++) {
        const v = dataArray[i] / 128.0;
        const y = (v * H) / 2;
        if (i === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
        x += sliceWidth;
      }

      ctx.lineTo(W, H / 2);
      ctx.stroke();

      rafRef.current = requestAnimationFrame(draw);
    };

    cancelAnimationFrame(rafRef.current);
    draw();
  };

  const startRealtimeRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          sampleRate: 16000,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        }
      });
      
      setAudioURL(null);
      setTranscription("");
      setInterimTranscription("");

      // Get auth session for WebSocket
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        toast.error("Not authenticated");
        return;
      }

      // Connect to WebSocket
      const wsUrl = `${import.meta.env.VITE_SUPABASE_URL.replace('https://', 'wss://')}/functions/v1/realtime-transcribe`;
      wsRef.current = new WebSocket(wsUrl);
      
      wsRef.current.onopen = () => {
        console.log("WebSocket connected");
        toast.success("Real-time transcription started!");
      };

      wsRef.current.onmessage = (event) => {
        const data = JSON.parse(event.data);
        console.log("WebSocket message:", data);
        
        if (data.type === "transcript") {
          if (data.isFinal) {
            setTranscription((prev) => prev + " " + data.transcript);
            setInterimTranscription("");
          } else {
            setInterimTranscription(data.transcript);
          }
        } else if (data.type === "error") {
          toast.error("Transcription error: " + data.message);
        }
      };

      wsRef.current.onerror = (error) => {
        console.error("WebSocket error:", error);
        toast.error("Connection error");
      };

      wsRef.current.onclose = () => {
        console.log("WebSocket closed");
      };

      // Set up audio processing
      audioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      const source = audioCtxRef.current.createMediaStreamSource(stream);
      const analyser = audioCtxRef.current.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      analyserRef.current = analyser;
      drawWave();

      // Create processor for streaming audio
      const processor = audioCtxRef.current.createScriptProcessor(4096, 1, 1);
      audioProcessorRef.current = processor;
      
      processor.onaudioprocess = (e) => {
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          const inputData = e.inputBuffer.getChannelData(0);
          
          // Convert to 16-bit PCM
          const int16Data = new Int16Array(inputData.length);
          for (let i = 0; i < inputData.length; i++) {
            const s = Math.max(-1, Math.min(1, inputData[i]));
            int16Data[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
          }
          
          // Convert to base64
          const uint8Data = new Uint8Array(int16Data.buffer);
          let binary = '';
          for (let i = 0; i < uint8Data.length; i++) {
            binary += String.fromCharCode(uint8Data[i]);
          }
          const base64Audio = btoa(binary);
          
          // Send to WebSocket
          wsRef.current.send(JSON.stringify({
            type: "audio",
            audio: base64Audio
          }));
        }
      };
      
      source.connect(processor);
      processor.connect(audioCtxRef.current.destination);

      setRecording(true);
      setMediaRecorder({ stream } as any);
    } catch (error) {
      console.error(error);
      toast.error("Microphone access denied!");
    }
  };

  const startRecording = async () => {
    if (isRealtime) {
      await startRealtimeRecording();
    } else {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        setAudioURL(null);
        setTranscription("");
        setInterimTranscription("");

        audioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
        const source = audioCtxRef.current.createMediaStreamSource(stream);
        const analyser = audioCtxRef.current.createAnalyser();
        analyser.fftSize = 2048;
        source.connect(analyser);
        analyserRef.current = analyser;
        drawWave();

        const mr = new MediaRecorder(stream);
        let chunks: Blob[] = [];

        mr.ondataavailable = (e) => {
          if (e.data.size > 0) chunks.push(e.data);
        };

        mr.onstop = async () => {
          const blob = new Blob(chunks, { type: "audio/webm" });
          const url = URL.createObjectURL(blob);
          setAudioURL(url);

          stream.getTracks().forEach((t) => t.stop());
          cancelAnimationFrame(rafRef.current);
          if (audioCtxRef.current) audioCtxRef.current.close();

          await uploadAudio(blob);
        };

        mr.start();
        setMediaRecorder(mr);
        setRecording(true);
      } catch (error) {
        console.error(error);
        toast.error("Microphone access denied!");
      }
    }
  };

  const stopRecording = () => {
    if (recording) {
      if (isRealtime && wsRef.current) {
        // Send stop signal to WebSocket
        wsRef.current.send(JSON.stringify({ type: "stop" }));
        wsRef.current.close();
        wsRef.current = null;
        
        // Stop audio processing
        if (audioProcessorRef.current) {
          audioProcessorRef.current.disconnect();
          audioProcessorRef.current = null;
        }
        
        // Stop media stream
        if (mediaRecorder?.stream) {
          (mediaRecorder as any).stream.getTracks().forEach((t: MediaStreamTrack) => t.stop());
        }
        
        cancelAnimationFrame(rafRef.current);
        if (audioCtxRef.current) audioCtxRef.current.close();
        
        toast.success("Recording stopped");
      } else if (mediaRecorder) {
        mediaRecorder.stop();
      }
      
      setRecording(false);
    }
  };

  const uploadAudio = async (blob: Blob) => {
    if (!user) return;
    setLoading(true);
    try {
      const fileName = `${user.id}/audio-${Date.now()}.webm`;
      
      const { error: uploadError } = await supabase.storage
        .from("audio-files")
        .upload(fileName, blob);

      if (uploadError) throw uploadError;

      const { data: functionData, error: functionError } = await supabase.functions.invoke(
        "transcribe-audio",
        {
          body: { fileName },
        }
      );

      if (functionError) throw functionError;
      
      setTranscription(functionData.transcription);
      
      // Save transcription to database
      await supabase.from("transcriptions").insert([{
        user_id: user.id,
        audio_file_name: fileName,
        transcription_text: functionData.transcription,
      }]);
      
      toast.success("Audio transcribed successfully!");
    } catch (error: any) {
      console.error(error);
      toast.error("Transcription failed: " + error.message);
    } finally {
      setLoading(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    
    if (!file.type.startsWith("audio/")) {
      toast.error("Please upload an audio file");
      return;
    }

    await uploadAudio(file);
  };

  const copyToClipboard = () => {
    navigator.clipboard.writeText(transcription || "");
    setCopied(true);
    toast.success("Copied to clipboard!");
    setTimeout(() => setCopied(false), 2000);
  };

  const downloadTranscript = () => {
    const blob = new Blob([transcription || ""], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `transcript-${Date.now()}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast.success("Download started!");
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    navigate("/login");
  };

  return (
    <div className="min-h-screen relative">
      <div 
        className="fixed inset-0 bg-cover bg-center -z-10"
        style={{ backgroundImage: `url(${heroBackground})` }}
      />
      <div className="fixed inset-0 bg-gradient-to-br from-background/90 via-background/85 to-primary/10 -z-10" />

      <div className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        <header className="flex items-center justify-between py-6">
          <div className="text-2xl font-bold">
            <span className="text-foreground">Speech</span>
            <span className="text-primary">ToText</span>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground hidden sm:inline">
              {user?.email}
            </span>
            <Button
              onClick={handleLogout}
              variant="destructive"
              size="sm"
              className="flex items-center gap-2"
            >
              <LogOut size={16} /> Logout
            </Button>
          </div>
        </header>

        <section className="text-center mt-6 mb-10">
          <h1 className="text-4xl sm:text-5xl md:text-6xl font-extrabold gradient-text leading-tight mb-4">
            No typing. No limits. Just speak.
          </h1>
          <p className="text-muted-foreground text-lg max-w-2xl mx-auto">
            Modern speech-to-text conversion that turns your spoken words into text in real time
          </p>
        </section>

        <main className="space-y-8">
          <div className="glass-card p-6">
            <h3 className="text-xl font-semibold mb-4 flex items-center gap-2">
              <FileText className="text-primary" size={24} />
              Record or Upload Audio
            </h3>

            <div className="rounded-lg bg-secondary/50 p-4 mb-4 min-h-[160px]">
              <canvas
                ref={canvasRef}
                className="w-full block rounded h-40"
                aria-label="waveform"
              />
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
              <div className="flex items-center gap-2 mb-3 sm:mb-0 w-full sm:w-auto justify-center">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={isRealtime}
                    onChange={(e) => setIsRealtime(e.target.checked)}
                    disabled={recording}
                    className="w-4 h-4"
                  />
                  <span className="text-muted-foreground">Real-time mode</span>
                </label>
              </div>
              
              {!recording ? (
                <Button
                  onClick={startRecording}
                  className="w-full sm:w-auto flex items-center gap-2 bg-primary hover:bg-primary/90"
                  disabled={loading}
                >
                  <Mic size={18} /> Start Recording
                </Button>
              ) : (
                <Button
                  onClick={stopRecording}
                  variant="destructive"
                  className="w-full sm:w-auto flex items-center gap-2"
                >
                  <StopCircle size={18} /> Stop Recording
                </Button>
              )}

              <label className="w-full sm:w-auto">
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full flex items-center gap-2 cursor-pointer"
                  disabled={loading}
                  asChild
                >
                  <span>
                    <Upload size={18} /> Upload Audio
                    <input
                      type="file"
                      accept="audio/*"
                      onChange={handleFileUpload}
                      className="hidden"
                    />
                  </span>
                </Button>
              </label>
            </div>

            {loading && (
              <p className="text-center text-muted-foreground mt-4">Processing audio...</p>
            )}
          </div>

          <div className="glass-card p-6">
            <div className="flex flex-col md:flex-row items-start justify-between gap-4 mb-4">
              <div>
                <h3 className="text-xl font-semibold flex items-center gap-2">
                  <FileText className="text-primary" size={24} />
                  Transcription
                </h3>
                <p className="text-sm text-muted-foreground mt-1">
                  Your transcript will appear below
                </p>
              </div>

              <div className="flex gap-2">
                <Button
                  onClick={copyToClipboard}
                  size="sm"
                  variant="secondary"
                  className="flex items-center gap-2"
                >
                  {copied ? <CheckCircle size={16} /> : <Copy size={16} />}
                  <span className="hidden sm:inline">{copied ? "Copied" : "Copy"}</span>
                </Button>
                <Button
                  onClick={downloadTranscript}
                  size="sm"
                  variant="secondary"
                  className="flex items-center gap-2"
                >
                  <Download size={16} />
                  <span className="hidden sm:inline">Download</span>
                </Button>
              </div>
            </div>

            <div className="bg-secondary/30 rounded-lg p-4 min-h-[300px] max-h-[400px] overflow-y-auto">
              {transcription || interimTranscription ? (
                <div className="text-foreground whitespace-pre-wrap leading-relaxed">
                  <span>{transcription}</span>
                  {interimTranscription && (
                    <span className="text-muted-foreground italic"> {interimTranscription}</span>
                  )}
                </div>
              ) : (
                <p className="text-muted-foreground">
                  {isRealtime 
                    ? "Start recording to see real-time transcription..." 
                    : "Start recording or upload an audio file to see transcription..."}
                </p>
              )}
            </div>

            {audioURL && (
              <div className="mt-4">
                <audio
                  ref={audioRef}
                  src={audioURL}
                  controls
                  className="w-full"
                />
              </div>
            )}
          </div>
        </main>

        <footer className="mt-12 pb-8 text-center text-muted-foreground">
          <p className="max-w-3xl mx-auto mb-4">
            Our Speech-to-Text app turns spoken words into editable text — fast and accurate.
          </p>
          <p className="text-sm">
            © {new Date().getFullYear()} SpeechToText — Let your voice take the lead.
          </p>
        </footer>
      </div>
    </div>
  );
};

export default Dashboard;
