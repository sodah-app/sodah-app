"use client";
import React, { useEffect, useRef, useState } from "react";
import { Camera, ShieldCheck, CheckCircle2, Users, Clock3, ScanFace, Lock, Unlock } from "lucide-react";
import { todayISO } from "@/lib/time";
function localTime() { return new Date().toTimeString().slice(0,5); }

function FaceAttendancePanel({ employees, onAttendanceAction, onClose, kioskLocked = false, onKioskLockChange, wallScanOnly = false }) {
  const [mode, setMode] = useState("scan");
  const [isMobileDevice, setIsMobileDevice] = useState(false);
  const [mobileScanning, setMobileScanning] = useState(false);
  useEffect(() => {
    let viewport = document.querySelector('meta[name="viewport"]');
    if (!viewport) {
      viewport = document.createElement("meta");
      viewport.name = "viewport";
      document.head.appendChild(viewport);
    }
    const previousViewport = viewport.content;
    viewport.content = "width=device-width, initial-scale=1, viewport-fit=cover";
    return () => { if (previousViewport) viewport.content = previousViewport; };
  }, []);

  useEffect(() => {
    // Detect handset browsers even when their webview reports a desktop-width viewport.
    const query = window.matchMedia("(max-width: 767px)");
    const isHandheld = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
    const update = () => setIsMobileDevice(query.matches || isHandheld());
    update();
    query.addEventListener?.("change", update);
    window.addEventListener("orientationchange", update);
    return () => {
      query.removeEventListener?.("change", update);
      window.removeEventListener("orientationchange", update);
    };
  }, []);
  const [employeeKey, setEmployeeKey] = useState("");
  const [consent, setConsent] = useState(false);
  const [cameraState, setCameraState] = useState("idle");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [detectedEmployee, setDetectedEmployee] = useState(null);
  const [attendanceResult, setAttendanceResult] = useState(null);
  const [capturedImage, setCapturedImage] = useState("");
  const [scanStage, setScanStage] = useState("idle");
  const capturedImageTimerRef = useRef(null);
  const [pinDialog, setPinDialog] = useState(false);
  const [pinMode, setPinMode] = useState("lock");
  const [pinValue, setPinValue] = useState("");
  const [pinError, setPinError] = useState("");
  const [kioskPinHash, setKioskPinHash] = useState("");
  useEffect(() => { try { setKioskPinHash(localStorage.getItem("sodah-face-kiosk-pin-hash") || ""); } catch {} }, []);
  const hashPin = async (value) => {
    const bytes = new TextEncoder().encode(value);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest)).map(v => v.toString(16).padStart(2, "0")).join("");
  };
  const openPinDialog = () => { setPinMode(kioskLocked ? "unlock" : "lock"); setPinValue(""); setPinError(""); setPinDialog(true); };
  const submitPinDialog = async (event) => {
    event.preventDefault();
    if (!/^\d{4,12}$/.test(pinValue)) { setPinError("Enter a PIN containing 4 to 12 digits."); return; }
    try {
      const hash = await hashPin(pinValue);
      if (pinMode === "lock") {
        setKioskPinHash(hash);
        try { localStorage.setItem("sodah-face-kiosk-pin-hash", hash); } catch {}
        onKioskLockChange?.(true);
        setMode("scan"); setDetectedEmployee(null); setAttendanceResult(null); setError("");
        setMessage("Kiosk locked. Camera scanning and attendance actions remain available.");
      } else {
        if (!kioskPinHash || hash !== kioskPinHash) { setPinError("Incorrect PIN. The kiosk remains locked."); return; }
        onKioskLockChange?.(false); setMode("scan"); setMessage("Kiosk unlocked.");
      }
      setPinDialog(false); setPinValue("");
    } catch { setPinError("Unable to verify the PIN. Please try again."); }
  };
  const videoRef = useRef(null);
  const streamRef = useRef(null);

  const stopCamera = () => {
    streamRef.current?.getTracks?.().forEach(track => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraState("idle");
  };

  const startCamera = async () => {
    setError(""); setMessage(""); setDetectedEmployee(null); setAttendanceResult(null); setCapturedImage("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Camera access is unavailable. Open this page over HTTPS on a supported browser.");
      return;
    }
    try {
      stopCamera();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraState("live");
      return true;
    } catch (e) {
      setError(e?.name === "NotAllowedError" ? "Camera permission was denied. Allow camera access and try again." : "Unable to start the camera. Check that another app is not using it.");
      return false;
    }
  };

  useEffect(() => () => {
    streamRef.current?.getTracks?.().forEach(track => track.stop());
  }, []);

  useEffect(() => {
    if (cameraState !== "live" || !videoRef.current || !streamRef.current) return;
    videoRef.current.srcObject = streamRef.current;
    videoRef.current.play().catch(() => setError("The camera preview could not start. Please retry."));
  }, [cameraState]);

  const runMobileScan = async () => {
    if (busy || mobileScanning) return;
    setMobileScanning(true);
    setError(""); setMessage(""); setDetectedEmployee(null); setAttendanceResult(null); setCapturedImage("");
    const started = await startCamera();
    if (!started) { setMobileScanning(false); return; }
    // Let the live preview mount, then capture as the green beam completes its top-to-bottom pass.
    await new Promise(resolve => setTimeout(resolve, 250));
    await submitFrame();
    // Keep the captured portrait and the success/error result on screen for three full seconds.
    await new Promise(resolve => setTimeout(resolve, 3000));
    stopCamera();
    setDetectedEmployee(null); setAttendanceResult(null); setCapturedImage("");
    setMessage(""); setError(""); setMobileScanning(false);
  };

  const captureFrame = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) throw new Error("Camera is not ready. Start the camera and position your face in the frame.");
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 960 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.86).split(",")[1];
  };

  const submitFrame = async () => {
    if (busy) return;
    if (mode === "enroll" && (!employeeKey || !consent)) {
      setError("Select an employee and confirm their informed consent before enrollment.");
      return;
    }
    if (capturedImageTimerRef.current) clearTimeout(capturedImageTimerRef.current);
    setCapturedImage("");
    setScanStage("adjusting");
    setBusy(true); setError(""); setMessage(mode === "scan" ? "Position your face in the frame and hold still…" : "Position the employee’s face and hold still…");
    try {
      // Give the employee one second to centre their face before taking the still image.
      await new Promise(resolve => setTimeout(resolve, 1000));
      const image = captureFrame();
      setScanStage("processing");
      const snapshot = `data:image/jpeg;base64,${image}`;
      setCapturedImage(snapshot);
      const selected = employees.find(e => e.key === employeeKey);
      const endpoint = mode === "enroll" ? "/api/timesheets/face/enroll" : "/api/timesheets/face/verify";
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mode === "enroll"
          ? { image, employee: { name: selected?.name || "", employeeId: selected?.employeeId || "" }, consent: true }
          : { image })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result?.success) {
        if (response.status === 404 || response.status === 501) throw new Error("Face recognition service is not connected yet. Configure the secure enrollment and verification API before using biometric check-in.");
        throw new Error(result?.error || (mode === "enroll" ? "Face enrollment failed." : "Face verification failed."));
      }
      if (mode === "enroll") {
        setMessage(result.message || `Face profile enrolled for ${selected?.name || "the employee"}.`);
        setConsent(false);
      } else if (result.matched && result.employee) {
        setDetectedEmployee(result.employee);
        const recorded = onAttendanceAction?.(result.employee);
        if (recorded?.success) {
          const hour = new Date().getHours();
          const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
          const actionLabel = recorded.action === "check-out" ? "checked out" : "checked in";
          setAttendanceResult({ action: recorded.action, time: recorded.time || localTime(), message: `${greeting}! ${result.employee.name || "Employee"} — ${actionLabel} successfully at ${recorded.time || localTime()}.` });
          setMessage(`${greeting}! ${result.employee.name || "Employee"} ${actionLabel} successfully.`);
        } else {
          setAttendanceResult(null);
          setError(recorded?.message || "Face recognized, but attendance could not be recorded. Please contact an administrator.");
        }
      } else {
        setDetectedEmployee(null);
        setAttendanceResult(null);
        setError(result.message || "No matching employee was found. Try again.");
      }
    } catch (e) {
      setError(e?.message || "Unable to process this face scan.");
    } finally {
      setBusy(false);
      setScanStage("idle");
      // Desktop kiosk uses a short preview timer. Mobile keeps the captured frame until
      // runMobileScan has shown the result for its full three-second confirmation window.
      if (!isMobileDevice) capturedImageTimerRef.current = setTimeout(() => setCapturedImage(""), 2500);
    }
  };

  useEffect(() => () => {
    if (capturedImageTimerRef.current) clearTimeout(capturedImageTimerRef.current);
  }, []);

  if (isMobileDevice) return <section className={`sodah-kiosk-mobile ${cameraState === "live" ? "is-camera-live" : ""} ${mobileScanning ? "is-scanning" : ""} ${capturedImage ? "has-capture" : ""}`} aria-label="Sodah Attendance face recognition kiosk">
    <style>{`
      .sodah-kiosk-mobile{--violet:#a927ff;--green:#00f58a;position:relative;isolation:isolate;box-sizing:border-box;width:100%;min-height:100svh;min-height:100dvh;overflow:hidden;padding:clamp(12px,2.2svh,22px) 18px calc(env(safe-area-inset-bottom,0px) + 14px);background:#03020a;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:space-between;font-family:inherit}
      .sodah-kiosk-mobile:before,.sodah-kiosk-mobile:after{content:"";position:absolute;z-index:-1;pointer-events:none;width:125%;height:16%;border:2px solid rgba(153,35,255,.9);border-radius:50%;filter:drop-shadow(0 0 13px #8d20ff);transform:rotate(-18deg)}
      .sodah-kiosk-mobile:before{top:-12%;left:-48%;background:linear-gradient(110deg,rgba(103,0,190,.34),transparent 70%)}
      .sodah-kiosk-mobile:after{bottom:-13%;right:-48%;background:linear-gradient(290deg,rgba(103,0,190,.25),transparent 70%)}
      .sm-brand{display:flex;align-items:center;justify-content:center;gap:9px;flex:0 0 auto;padding-top:clamp(4px,1svh,10px);z-index:3}
      .sm-brand-mark{font-size:clamp(31px,8vw,42px);line-height:1;color:#bd28ff;text-shadow:0 0 18px #9821ff}
      .sm-brand-copy{display:flex;flex-direction:column;line-height:1.02}
      .sm-brand-copy strong{font-size:clamp(29px,7.5vw,37px);font-weight:900;letter-spacing:-1.2px}
      .sm-brand-copy span{font-size:clamp(20px,5.2vw,25px);font-weight:850;color:#bd45ff;margin-top:5px}
      .sm-sleep-stage{width:100%;flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:space-evenly;padding:clamp(8px,2svh,20px) 0 0;gap:clamp(12px,2svh,22px)}
      .sm-scanner{position:relative;flex:0 1 auto;width:min(69vw,39svh,310px);height:auto;aspect-ratio:1;border-radius:50%;display:grid;place-items:center;background:radial-gradient(circle,#07100e 0%,#070511 67%,#0b0317 100%);border:5px solid #a526ff;box-shadow:0 0 12px #b02cff,0 0 30px rgba(164,35,255,.78),inset 0 0 30px rgba(145,24,255,.22)}
      .sm-scanner:before{content:"";position:absolute;inset:8%;border-radius:50%;border:1px solid rgba(177,70,255,.72);box-shadow:inset 0 0 22px rgba(161,42,255,.22)}
      .sm-face-art{position:relative;z-index:1;width:62%;height:72%;filter:drop-shadow(0 0 8px rgba(0,255,130,.55))}
      .sm-face-art svg{width:100%;height:100%;overflow:visible}
      .sm-corners{position:absolute;inset:22%;z-index:2;pointer-events:none}
      .sm-corners i{position:absolute;width:19%;height:19%;border:0 solid #00f28a;filter:drop-shadow(0 0 7px #00ff91)}
      .sm-corners i:nth-child(1){top:0;left:0;border-top-width:6px;border-left-width:6px;border-radius:14px 0 0}
      .sm-corners i:nth-child(2){top:0;right:0;border-top-width:6px;border-right-width:6px;border-radius:0 14px 0 0}
      .sm-corners i:nth-child(3){bottom:0;left:0;border-bottom-width:6px;border-left-width:6px;border-radius:0 0 0 14px}
      .sm-corners i:nth-child(4){bottom:0;right:0;border-bottom-width:6px;border-right-width:6px;border-radius:0 0 14px}
      .sm-beam{position:absolute;left:7%;right:7%;top:8%;height:3px;z-index:5;opacity:0;background:#27ff91;box-shadow:0 0 8px 2px #00ff88,0 0 24px 7px rgba(0,255,120,.78);pointer-events:none}
      .is-scanning .sm-beam{opacity:1;animation:smTopDownSweep 1.35s cubic-bezier(.35,.05,.25,1) 1 forwards}
      @keyframes smTopDownSweep{0%{top:8%;opacity:.2}12%{opacity:1}88%{opacity:1}100%{top:91%;opacity:.85}}
      .sm-action-wrap{position:relative;width:min(76vw,360px);flex:0 0 auto;display:flex;justify-content:center;margin:0 auto clamp(52px,9svh,82px)}
      .sm-action{width:100%;min-height:clamp(62px,9svh,78px);border:3px solid #c04cff;border-radius:999px;background:linear-gradient(100deg,#19002f,#30005b 50%,#18002d);color:#fff;font-size:clamp(23px,6vw,30px);font-weight:850;box-shadow:0 0 12px #b52dff,0 0 28px rgba(166,31,255,.68);cursor:pointer}
      .sm-action:disabled{opacity:.72}
      .sm-hand{position:absolute;top:calc(100% - 1px);left:50%;width:clamp(66px,18vw,82px);height:clamp(88px,23vw,108px);transform:translateX(-50%);z-index:4;pointer-events:none;filter:drop-shadow(0 0 8px rgba(0,255,135,.72));animation:smTap 1.25s ease-in-out infinite}
      .sm-hand svg{width:100%;height:100%;overflow:visible}
      @keyframes smTap{0%,100%{translate:0 0}45%,60%{translate:0 -9px}}
      .sm-camera-video,.sm-captured-photo{position:fixed;inset:0;width:100%;height:100%;object-fit:cover;z-index:1;transform:scaleX(-1)}
      .sm-camera-shade{position:fixed;inset:0;z-index:2;pointer-events:none;background:linear-gradient(180deg,rgba(0,0,0,.32),transparent 28%,transparent 66%,rgba(0,0,0,.42))}
      .is-camera-live{display:block;min-height:100svh;min-height:100dvh;padding:0;background:#000}
      .is-camera-live .sm-brand{position:fixed;top:calc(env(safe-area-inset-top,0px) + 13px);left:0;right:0;z-index:6}
      .is-camera-live .sm-brand-mark{font-size:24px}.is-camera-live .sm-brand-copy strong{font-size:20px}.is-camera-live .sm-brand-copy span{font-size:14px}
      .is-camera-live .sm-sleep-stage{position:fixed;inset:0;display:block;padding:0;z-index:4;pointer-events:none}
      .is-camera-live .sm-scanner{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(70vw,38svh,310px);height:auto;aspect-ratio:1;background:rgba(3,2,10,.08)}
      .is-camera-live .sm-action-wrap{position:fixed;left:12%;bottom:calc(env(safe-area-inset-bottom,0px) + 12px);width:76%;margin:0;z-index:6;pointer-events:auto}
      .is-camera-live .sm-action{min-height:56px;font-size:20px}
      .is-camera-live .sm-hand{display:none}
      .sm-result-card{position:fixed;left:16px;right:16px;bottom:calc(env(safe-area-inset-bottom,0px) + 18px);z-index:8;padding:14px 15px 13px;border:1.5px solid #20ff83;border-radius:19px;background:rgba(0,17,10,.94);box-shadow:0 0 22px rgba(0,255,130,.34);text-align:center;color:#fff;backdrop-filter:blur(12px)}
      .sm-result-card.is-error{border-color:#ff607a;background:rgba(28,4,12,.96);box-shadow:0 0 20px rgba(255,50,90,.25)}
      .sm-result-top{display:flex;align-items:center;gap:12px;text-align:left}
      .sm-result-photo{width:58px;height:58px;flex:0 0 58px;border-radius:50%;object-fit:cover;border:2px solid #26ff91}
      .sm-result-person{min-width:0;flex:1}.sm-result-name{font-size:18px;font-weight:900;line-height:1.15}.sm-result-id{font-size:14px;color:#c4cbd4;margin-top:4px;font-weight:650}
      .sm-result-check{width:42px;height:42px;flex:0 0 42px;border-radius:50%;display:grid;place-items:center;background:#00c943;color:#fff;font-size:27px;font-weight:900}
      .sm-result-message{margin-top:10px;padding:10px 8px;border-radius:999px;background:linear-gradient(90deg,#007d28,#00b83c);font-size:16px;font-weight:900;line-height:1.2}
      .sm-result-card.is-error .sm-result-message{background:#5b1225;color:#ffd2da;border-radius:12px}
      .sm-result-time{margin-top:9px;font-size:13px;font-weight:650;color:#f1f5f9}
      .sm-result-time b{margin:0 5px}
      .has-capture .sm-camera-video{display:none}
      .has-capture .sm-camera-shade{background:rgba(0,0,0,.22)}
      .has-capture .sm-sleep-stage{display:none}
      @media(max-height:700px){.sodah-kiosk-mobile{padding-top:8px}.sm-scanner{width:min(62vw,34svh,260px)}.sm-sleep-stage{gap:8px}.sm-action-wrap{margin-bottom:clamp(48px,8svh,66px)}.sm-action{min-height:56px}.sm-hand{height:78px}}
    `}</style>
    <header className="sm-brand"><span className="sm-brand-mark">✿</span><span className="sm-brand-copy"><strong>Sodah</strong><span>Attendance</span></span></header>
    {cameraState === "live" && !capturedImage && <video ref={videoRef} className="sm-camera-video" autoPlay playsInline muted aria-label="Live face attendance camera"/>}
    {cameraState === "live" && <div className="sm-camera-shade" aria-hidden="true"/>}
    {capturedImage && <img className="sm-captured-photo" src={capturedImage} alt="Captured employee face"/>}
    <div className="sm-sleep-stage">
      <div className="sm-scanner" aria-hidden="true">
        <div className="sm-face-art"><svg viewBox="0 0 200 230" fill="none" xmlns="http://www.w3.org/2000/svg">
          <g stroke="#00F28A" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
            <path d="M100 5C57 5 31 35 31 91C31 157 55 204 100 225C145 204 169 157 169 91C169 35 143 5 100 5Z"/>
            <path d="M100 5V225M31 91Q100 52 169 91M31 116Q100 98 169 116M40 151Q100 168 160 151M55 184Q100 202 145 184"/>
            <path d="M61 10Q43 70 55 145Q67 196 100 225M139 10Q157 70 145 145Q133 196 100 225"/>
            <path d="M34 96Q10 88 10 125Q11 155 37 159M166 96Q190 88 190 125Q189 155 163 159"/>
            <path d="M43 117Q69 96 92 117Q69 139 43 117ZM108 117Q131 96 157 117Q131 139 108 117Z"/>
            <path d="M100 119L84 161L100 176L116 161Z M68 187Q100 205 132 187"/>
            <path d="M47 68Q100 47 153 68M43 83Q100 64 157 83M47 145Q100 160 153 145M62 205Q100 218 138 205"/>
            <path d="M78 130Q100 137 122 130M83 165Q100 171 117 165"/>
          </g></svg></div>
        <div className="sm-corners"><i/><i/><i/><i/></div>
        {cameraState === "live" && !capturedImage && <div className="sm-beam"/>}
      </div>
      <div className="sm-action-wrap"><button type="button" className="sm-action" onClick={runMobileScan} disabled={busy || mobileScanning}>{mobileScanning ? "Scanning…" : "Click Here"}</button>
        {!mobileScanning && <div className="sm-hand" aria-hidden="true"><svg viewBox="0 0 80 112" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M31 105V54Q31 45 39 45Q47 45 47 54V78V68Q47 59 55 59Q63 59 63 68V82V75Q63 67 70 67Q77 67 77 76V91Q77 108 61 108H42Q31 108 24 99L5 77Q0 71 5 65Q10 60 16 65L31 82Z" fill="#05040c" stroke="#fff" strokeWidth="4" strokeLinejoin="round"/><path d="M27 108H65V112H27Z" fill="#a42bff" stroke="#fff" strokeWidth="2"/></svg></div>}
      </div>
    </div>
    {capturedImage && (attendanceResult || error || message || detectedEmployee) && <div className={`sm-result-card ${error ? "is-error" : ""}`} role={error ? "alert" : "status"}>
      <div className="sm-result-top">
        <img className="sm-result-photo" src={capturedImage} alt="Captured employee"/>
        <div className="sm-result-person">{detectedEmployee?.name && <div className="sm-result-name">{detectedEmployee.name}</div>}{detectedEmployee?.employeeId && <div className="sm-result-id">ID: {detectedEmployee.employeeId}</div>}</div>
        {!error && attendanceResult && <div className="sm-result-check">✓</div>}
      </div>
      <div className="sm-result-message">{error || attendanceResult?.message || message}</div>
      {attendanceResult && <div className="sm-result-time">▦ Today <b>•</b> {attendanceResult.time || localTime()}</div>}
    </div>}
    {cameraState === "live" && !capturedImage && error && <div className="sm-result-card is-error" role="alert"><div className="sm-result-message">{error}</div></div>}
  </section>;

  return <section className="ts-panel ts-face-panel ts-kiosk-panel">
    <div className="ts-panel-header ts-face-panel-header"><div><h2>Employee Attendance Kiosk</h2><p>Face recognition connected to the existing employee timesheet and attendance rules.</p></div><div className="ts-face-lock-controls"><label className="ts-kiosk-lock-control"><span className="ts-kiosk-lock-label">Kiosk</span><button type="button" role="switch" aria-checked={kioskLocked} aria-label={kioskLocked ? "Unlock attendance kiosk" : "Lock attendance kiosk"} className={`ts-kiosk-lock-switch ${kioskLocked ? "is-on" : ""}`} onClick={openPinDialog}><span className="ts-kiosk-lock-action">{kioskLocked ? <><Unlock size={13}/> Unlock</> : <><Lock size={13}/> Lock</>}</span><span className="ts-kiosk-lock-switch-thumb"/></button></label></div></div>
    <div className="ts-kiosk-layout">
      <div className="ts-face-camera-card ts-kiosk-camera-card">
        <div className="ts-kiosk-camera-head"><span className="ts-face-live-pill"><i/>{cameraState === "live" ? "LIVE SCAN" : "CAMERA OFF"}</span><span className="ts-kiosk-connected"><CheckCircle2 size={15}/> Connected to Employee Timesheet</span></div>
        <div className="ts-face-mode-tabs"><button type="button" className={mode === "scan" ? "active" : ""} onClick={()=>{setMode("scan");setError("");setMessage("");setDetectedEmployee(null);setAttendanceResult(null);setCapturedImage("");}}>Attendance Kiosk</button>{!kioskLocked && <button type="button" className={mode === "enroll" ? "active" : ""} onClick={()=>{setMode("enroll");setError("");setMessage("");setDetectedEmployee(null);setAttendanceResult(null);setCapturedImage("");}}>Admin Face Enrollment</button>}</div>
        {mode === "enroll" && <label className="ts-face-field"><span>Employee</span><select value={employeeKey} onChange={e=>setEmployeeKey(e.target.value)}><option value="">Select employee</option>{employees.map(e=><option key={e.key} value={e.key}>{e.name}{e.employeeId ? ` • ${e.employeeId}` : ""}</option>)}</select></label>}
        <div className="ts-face-video-wrap">
          {cameraState === "live" ? <video ref={videoRef} autoPlay playsInline muted aria-label="Live face camera preview" style={capturedImage ? { visibility:"hidden" } : undefined}/> : <div className="ts-face-camera-placeholder"><Camera size={54}/><strong>Employee Face Scan</strong><span>Start the camera and position your face in the centre of the frame.</span></div>}
          {capturedImage && <img className="ts-face-captured" src={capturedImage} alt="Captured face image for verification"/>}
          <div className="ts-face-corners" aria-hidden="true"><i/><i/><i/><i/></div>
        </div>
        {mode === "enroll" && <label className="ts-face-consent"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/><span>I confirm this employee has been informed and has freely agreed to biometric face enrollment. They can use the standard attendance method instead.</span></label>}
        <div className="ts-face-actions ts-kiosk-camera-actions"><button type="button" className="secondary" onClick={cameraState === "live" ? stopCamera : startCamera}>{cameraState === "live" ? "Stop Camera" : "Start Camera"}</button><button type="button" className="primary" onClick={submitFrame} disabled={busy || cameraState !== "live" || (mode === "enroll" && (!employeeKey || !consent))}>{busy ? (scanStage === "adjusting" ? "Adjusting…" : "Processing…") : mode === "enroll" ? "Capture & Register Face" : "Scan & Check Attendance"}</button></div>
        {busy && scanStage === "adjusting" && <div className="ts-face-message success" role="status"><ScanFace size={16}/> Position your face and hold still. Capturing in 1 second…</div>}
        {capturedImage && <div className="ts-face-message success" role="status"><ScanFace size={16}/> Face captured — processing this still image. The camera preview will return automatically.</div>}
        {message && <div className="ts-face-message success" role="status"><ShieldCheck size={17}/>{message}</div>}
        {error && <div className="ts-face-message error" role="alert">{error}</div>}
      </div>
      <aside className="ts-kiosk-employee-card">
        <div className="ts-kiosk-result-banner"><CheckCircle2 size={24}/><div><strong>{attendanceResult ? (attendanceResult.action === "check-in" ? "Check-In Successful" : "Check-Out Successful") : detectedEmployee ? "Employee Identified" : "Ready for Attendance"}</strong><span>{attendanceResult ? attendanceResult.message : "Scan your face to display your employee details."}</span></div></div>
        {detectedEmployee ? <>
          <div className="ts-kiosk-person"><div className="ts-kiosk-avatar"><Users size={30}/></div><div><strong>{detectedEmployee.name || "Employee"}</strong><span>Employee ID: {detectedEmployee.employeeId || "Not provided"}</span><span>{detectedEmployee.department || detectedEmployee.role || "Employee"}</span></div></div>
          <div className="ts-kiosk-meta"><span><small>Date</small><b>{todayISO()}</b></span><span><small>Time</small><b>{localTime()}</b></span></div>
          {attendanceResult && <div className="ts-kiosk-locked-note">{attendanceResult.message} Recorded in the existing employee timesheet.</div>}
        </> : <div className="ts-kiosk-empty"><ScanFace size={38}/><strong>No employee detected yet</strong><span>After a successful scan, attendance is recorded automatically and the employee details appear here.</span></div>}
        <div className="ts-kiosk-rules"><strong>Attendance protection</strong><span>• Duplicate check-ins are blocked.</span><span>• Check-out follows the current minimum / automatic duty rules.</span><span>• All attendance changes use the existing employee timesheet records.</span></div>
      </aside>
    </div>
    {pinDialog && <div className="ts-face-pin-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setPinDialog(false); }}><form className="ts-face-pin-dialog" onSubmit={submitPinDialog} role="dialog" aria-modal="true" aria-labelledby="ts-face-pin-title"><div className="ts-face-pin-icon"><ShieldCheck size={22}/></div><h3 id="ts-face-pin-title">{pinMode === "lock" ? "Lock attendance kiosk" : "Unlock attendance kiosk"}</h3><p>{pinMode === "lock" ? "Create a private PIN. Employees will only be able to use face scanning and attendance actions while the kiosk is locked." : "Enter the administrator PIN to restore the full Sodah worksheet controls."}</p><label><span>{pinMode === "lock" ? "Create PIN" : "Administrator PIN"}</span><input autoFocus inputMode="numeric" type="password" maxLength={12} value={pinValue} onChange={e => setPinValue(e.target.value.replace(/\D/g, "").slice(0,12))} placeholder="4–12 digits" /></label>{pinError && <div className="ts-face-pin-error" role="alert">{pinError}</div>}<div className="ts-face-pin-actions"><button type="button" className="secondary" onClick={() => setPinDialog(false)}>Cancel</button><button type="submit" className="primary">{pinMode === "lock" ? "Confirm & Lock" : "Unlock kiosk"}</button></div></form></div>}
  </section>;
}

export default FaceAttendancePanel;
