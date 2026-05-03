import { useEffect, useRef, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { io, type Socket } from "socket.io-client";

type Status = "connecting" | "connected" | "disconnected";

export default function App() {
  const [status, setStatus] = useState<Status>("connecting");
  const [latency, setLatency] = useState<number | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const lastPingRef = useRef<number>(0);

  useEffect(() => {
    // Same-origin: nginx routes /socket.io/* to the backend on 127.0.0.1:4101
    const socket = io({ path: "/socket.io" });
    socketRef.current = socket;

    socket.on("connect", () => setStatus("connected"));
    socket.on("disconnect", () => {
      setStatus("disconnected");
      setLatency(null);
    });
    socket.on("pong", () => {
      setLatency(Math.round(performance.now() - lastPingRef.current));
    });

    const interval = window.setInterval(() => {
      lastPingRef.current = performance.now();
      socket.emit("ping");
    }, 3000);

    return () => {
      window.clearInterval(interval);
      socket.disconnect();
    };
  }, []);

  const overlayText =
    status === "connected"
      ? `Connected${latency != null ? ` · ${latency} ms` : " · …"}`
      : status === "disconnected"
      ? "Disconnected"
      : "Connecting…";

  return (
    <>
      <Canvas
        style={{ position: "fixed", inset: 0 }}
        camera={{ position: [0, 6, 8], fov: 50 }}
      >
        <color attach="background" args={["#0a1628"]} />
        <ambientLight intensity={0.5} />
        <directionalLight position={[10, 10, 5]} intensity={1.2} />
        {/* Placeholder "board" — flat green plane lying on the XZ floor */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
          <planeGeometry args={[10, 10]} />
          <meshStandardMaterial color="#2d6a4f" />
        </mesh>
        <OrbitControls />
      </Canvas>
      <div
        style={{
          position: "fixed",
          top: 12,
          left: 12,
          padding: "8px 12px",
          background: "rgba(0,0,0,0.6)",
          color: "#fff",
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          fontSize: 13,
          borderRadius: 6,
          userSelect: "none",
          pointerEvents: "none",
        }}
      >
        {overlayText}
      </div>
    </>
  );
}
