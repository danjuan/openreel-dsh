import React, { useMemo, useState } from "react";
import type { ClipMotionPath } from "@openreel/core";
import {
  generateBezierPath, generateDefaultControlPoints, motionPathGeometry, sampleMotionPath,
} from "@openreel/core";
import { MotionPathHandles } from "./MotionPathHandles";

interface MotionPathOverlayProps {
  config: ClipMotionPath;
  canvasWidth: number;
  canvasHeight: number;
  currentTime: number;
  clipDuration: number;
  unitWidth: number;
  unitHeight: number;
  origin: { x: number; y: number };
  onChange: (path: ClipMotionPath) => void;
  disabled?: boolean;
}

export const MotionPathOverlay: React.FC<MotionPathOverlayProps> = ({
  config, canvasWidth, canvasHeight, currentTime, clipDuration,
  unitWidth, unitHeight, origin, onChange, disabled = false,
}) => {
  const [selectedPoint, setSelectedPoint] = useState<number | null>(null);
  const [hoveredPoint, setHoveredPoint] = useState<number | null>(null);
  // Drag a temporary path and commit exactly once on release. Never mutate history.
  const [draft, setDraft] = useState<{ base: ClipMotionPath; value: ClipMotionPath } | null>(null);
  const path = draft?.base === config ? draft.value : config;
  const left = unitWidth === 1 ? canvasWidth / 2 + origin.x : origin.x * unitWidth;
  const top = unitHeight === 1 ? canvasHeight / 2 + origin.y : origin.y * unitHeight;
  const screenPoints = useMemo(() => {
    const position = ({ x, y }: { x: number; y: number }) => ({
      x: left + x * unitWidth, y: top + y * unitHeight,
    });
    return motionPathGeometry(path).map(point => {
      const screen = position(point);
      return {
        ...screen, time: point.time, screenX: screen.x, screenY: screen.y,
        controlPoints: point.controlPoints && {
          cp1: position(point.controlPoints.cp1), cp2: position(point.controlPoints.cp2),
        },
      };
    });
  }, [path, left, top, unitWidth, unitHeight]);
  const svgPath = generateBezierPath(screenPoints);
  const currentPosition = sampleMotionPath(screenPoints, clipDuration > 0 ? currentTime / clipDuration : 0);

  function move(index: number, x: number, y: number, handle?: "cp1" | "cp2") {
    const next = { x: (x - left) / unitWidth, y: (y - top) / unitHeight };
    const points = config.points.map((point, i) => {
      if (i !== index) return point;
      const { controlPoints } = point;
      if (!controlPoints) return { ...point, ...next };
      if (handle) return { ...point, controlPoints: { ...controlPoints, [handle]: next } };
      const shift = (p: { x: number; y: number }) => ({
        x: p.x + next.x - point.x, y: p.y + next.y - point.y,
      });
      return {
        ...point, ...next,
        controlPoints: { cp1: shift(controlPoints.cp1), cp2: shift(controlPoints.cp2) },
      };
    });
    setDraft({ base: config, value: { ...config, points } });
  }

  function handlePathClick(event: React.MouseEvent<SVGPathElement>) {
    const svg = event.currentTarget.ownerSVGElement;
    if (disabled || !svg) return;
    const rect = svg.getBoundingClientRect();
    const x = (event.clientX - rect.left) * canvasWidth / rect.width;
    const y = (event.clientY - rect.top) * canvasHeight / rect.height;
    let distance = Infinity;
    let time = 0;
    // Find the nearest point on the actual curve, including bent segments.
    for (let i = 0; i < screenPoints.length - 1; i++) {
      const a = screenPoints[i], b = screenPoints[i + 1];
      for (let step = 1; step < 64; step++) {
        const t = a.time + (b.time - a.time) * step / 64;
        const p = sampleMotionPath([a, b], t)!;
        const d = Math.hypot(x - p.x, y - p.y);
        if (d < distance) { distance = d; time = t; }
      }
    }
    const point = { x: (x - left) / unitWidth, y: (y - top) / unitHeight, time };
    onChange({ ...config, points: generateDefaultControlPoints([...config.points, point]) });
  }

  if (!config.enabled || !config.showPath) {
    return null;
  }

  return (
    <svg
      className="absolute inset-0 pointer-events-none"
      width="100%"
      height="100%"
      viewBox={`0 0 ${canvasWidth} ${canvasHeight}`}
      preserveAspectRatio="none"
      style={{ overflow: "visible" }}
    >
      <defs>
        <marker
          id="motion-path-arrow"
          markerWidth="6"
          markerHeight="6"
          refX="3"
          refY="3"
          orient="auto"
          markerUnits="strokeWidth"
        >
          <path d="M0,0 L6,3 L0,6 Z" fill="#22d3ee" />
        </marker>
      </defs>

      {svgPath && (
        <>
          <path
            d={svgPath}
            fill="none"
            stroke="#22d3ee"
            strokeWidth="2"
            strokeDasharray="6 3"
            opacity="0.8"
            className="pointer-events-auto cursor-crosshair"
            onClick={handlePathClick}
          />

          <path
            d={svgPath}
            fill="none"
            stroke="transparent"
            strokeWidth="16"
            className="pointer-events-auto cursor-crosshair"
            onClick={handlePathClick}
          />
        </>
      )}

      <MotionPathHandles
        points={config.pathType === "bezier" ? screenPoints :
          screenPoints.map(p => ({ ...p, controlPoints: undefined }))}
        canvasWidth={canvasWidth}
        canvasHeight={canvasHeight}
        selectedPoint={selectedPoint}
        hoveredPoint={hoveredPoint}
        disabled={disabled}
        onPointSelect={index => setSelectedPoint(prev => prev === index ? null : index)}
        onPointHover={setHoveredPoint}
        onPointMove={(index, x, y) => move(index, x, y)}
        onPointRemove={index => {
          const points = config.points.filter((_, i) => i !== index);
          points[0] = { ...points[0], time: 0 };
          points[points.length - 1] = { ...points[points.length - 1], time: 1 };
          onChange({ ...config, points });
        }}
        onControlPointMove={(index, handle, x, y) => move(index, x, y, handle)}
        onDragEnd={() => {
          if (!disabled && draft?.base === config) onChange(draft.value);
          setDraft(null);
        }}
      />

      {currentPosition && (
        <g transform={`translate(${currentPosition.x}, ${currentPosition.y})`}>
          <circle r="8" fill="#22d3ee" opacity="0.3" />
          <circle r="5" fill="#22d3ee" />
          <circle r="3" fill="white" />
        </g>
      )}

      {screenPoints.map((point, index) => (
        <text
          key={`label-${index}`}
          x={point.screenX + 12}
          y={point.screenY - 12}
          fill="white"
          fontSize="10"
          fontFamily="system-ui"
          className="pointer-events-none select-none"
        >
          {(point.time * 100).toFixed(0)}%
        </text>
      ))}
    </svg>
  );
};
