import { inspectorLabel } from "../../../pi/inspector-copy";
import React from "react";
import { ToolcraftButton as Button } from "@openreel/ui";
import { ToolcraftCard as Card } from "@openreel/ui";
import { ToolcraftClickableCard as ClickableCard } from "@openreel/ui";
import { ToolcraftIconButton as IconButton } from "@openreel/ui";
import { ToolcraftText as Text } from "@openreel/ui";
import { MockToggle } from "./shell/InspectorControls";
import { Route, Trash2, Plus, Eye, EyeOff } from "@/icons/lucide-compat";
import { useClipMotionPath } from "./use-clip-motion-path";
import { useUIStore } from "../../../stores/ui-store";
import { generateDefaultControlPoints, type ClipMotionPath } from "@openreel/core";

interface MotionPathSectionProps {
  clipId: string;
}

export const MotionPathSection: React.FC<MotionPathSectionProps> = ({
  clipId,
}) => {
  const { clip, path: motionPath, update, width, locked } = useClipMotionPath(clipId);
  const { motionPathMode, motionPathClipId, setMotionPathMode } = useUIStore();
  const isEditing = motionPathMode && motionPathClipId === clipId;

  function patch(changes: Partial<ClipMotionPath>) {
    if (motionPath) update({ ...motionPath, ...changes });
  }

  function handleEnableToggle(enabled: boolean) {
    if (motionPath) patch({ enabled });
    else if (enabled) {
      update({
        enabled, pathType: "bezier", showPath: true, autoOrient: false, alignOrigin: [0.5, 0.5],
        points: generateDefaultControlPoints([
          { x: 0, y: 0, time: 0 },
          { x: 100 / width, y: 0, time: 1 },
        ]),
      });
    }
    if (!enabled && isEditing) setMotionPathMode(false);
  }

  function handleAddPoint() {
    if (!motionPath) return;
    const points = motionPath.points;
    const last = points[points.length - 1];
    // Preserve relative spacing while reserving time for the new final segment.
    const ratio = (points.length - 1) / points.length;
    patch({ points: generateDefaultControlPoints([
      ...points.map(point => ({ ...point, time: point.time * ratio })),
      { x: last.x + 50 / width, y: last.y, time: 1 },
    ]) });
  }

  function handleClearPath() {
    update(undefined);
    if (isEditing) setMotionPathMode(false);
  }

  function handleEditMode() {
    if (!isEditing && !motionPath?.showPath) patch({ showPath: true });
    setMotionPathMode(!isEditing, clipId);
  }

  if (!clip) {
    return (
      <Text type="supporting" color="secondary" className="py-8 text-center text-xs">
        No clip selected
      </Text>
    );
  }

  const isEnabled = motionPath?.enabled ?? false;
  const showPath = motionPath?.showPath ?? true;
  const autoOrient = motionPath?.autoOrient ?? false;
  const pathType = motionPath?.pathType ?? "bezier";
  const pointCount = motionPath?.points.length ?? 0;

  return (
    <fieldset className="space-y-4" disabled={locked}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Route size={14} className="text-primary" />
          <Text type="supporting" color="primary" className="text-xs font-medium">
            Motion Path
          </Text>
        </div>
        <MockToggle
          ariaLabel="Enable motion path"
          checked={isEnabled}
          onChange={handleEnableToggle}
        />
      </div>

      {isEnabled && (
        <>
          <Card variant="muted" padding={3} className="space-y-3">
            <div className="flex items-center justify-between">
              <Text type="supporting" color="secondary" className="text-[10px]">
                Show Path
              </Text>
              <div className="flex items-center gap-2">
                <IconButton
                  label={showPath ? "Hide path" : "Show path"}
                  icon={showPath ? <Eye size={12} /> : <EyeOff size={12} />}
                  variant={showPath ? "primary" : "secondary"}
                  size="sm"
                  onClick={() => patch({ showPath: !showPath })}
                  className={`p-1.5 rounded transition-colors ${
                    showPath
                      ? "bg-primary/20 text-primary"
                      : "bg-bg-elev text-fg-3"
                  }`}
                />
              </div>
            </div>

            <div className="flex items-center justify-between">
              <Text type="supporting" color="secondary" className="text-[10px]">
                Auto Orient
              </Text>
              <MockToggle
                ariaLabel="Auto Orient"
                checked={autoOrient}
                onChange={(value) => patch({ autoOrient: value })}
              />
            </div>

            <div className="space-y-1">
              <Text type="supporting" color="secondary" className="text-[10px]">
                Path Type
              </Text>
              <div className="grid grid-cols-3 gap-1">
                {(["linear", "bezier", "catmull-rom"] as const).map((type) => (
                  <ClickableCard
                    key={type}
                    label={`Set path type to ${inspectorLabel(type)}`}
                    onClick={() => patch({ pathType: type })}
                    className={`py-1.5 rounded text-[9px] capitalize transition-colors ${
                      pathType === type
                        ? "bg-primary text-white"
                        : "bg-bg-elev border border-border text-fg-2 hover:text-fg"
                    }`}
                  >
                    {type === "catmull-rom" ? "Smooth" : inspectorLabel(type)}
                  </ClickableCard>
                ))}
              </div>
            </div>
          </Card>

          <Card variant="muted" padding={3} className="flex items-center justify-between">
            <div className="flex flex-col gap-0.5">
              <Text type="supporting" color="secondary" className="text-[10px]">
                Path Points
              </Text>
              <Text type="body" color="primary" className="text-sm font-medium">
                {pointCount} points
              </Text>
            </div>
            <div className="flex items-center gap-1">
              <IconButton
                label="Add point"
                icon={<Plus size={12} />}
                variant="primary"
                size="sm"
                onClick={handleAddPoint}
                className="p-1.5 rounded bg-primary/20 text-primary hover:bg-primary/30 transition-colors"
              />
              <IconButton
                label="Clear path"
                icon={<Trash2 size={12} />}
                variant="secondary"
                size="sm"
                onClick={handleClearPath}
                className="p-1.5 rounded bg-red-500/20 text-red-400 hover:bg-red-500/30 transition-colors"
              />
            </div>
          </Card>

          <Button
            label={isEditing ? "Exit Edit Mode" : "Edit Path on Canvas"}
            icon={<Route size={14} />}
            variant={isEditing ? "primary" : "secondary"}
            size="sm"
            onClick={handleEditMode}
            className={`w-full ${
              isEditing
                ? "bg-primary text-white"
                : "bg-bg-2 text-fg border border-border hover:bg-bg-elev"
            }`}
          />

          {isEditing && (
            <Card variant="muted" padding={2} className="border border-primary/30 bg-primary/10">
              <Text type="supporting" className="text-[9px] text-primary">
                <Text as="span" type="supporting" className="font-medium text-primary">
                  Editing:
                </Text>{" "}
                Click on the path
                to add points. Drag points to move them. Right-click to remove.
                Drag handles to adjust curves.
              </Text>
            </Card>
          )}

          <Card variant="muted" padding={2} className="border border-border bg-bg-2/50">
            <Text type="supporting" color="secondary" className="text-[9px]">
              <Text as="span" type="supporting" className="font-medium text-fg-2">
                Tip:
              </Text>{" "}
              Motion paths animate the clip's position along a curved path over
              time. Use bezier handles for smooth curves.
            </Text>
          </Card>
        </>
      )}
    </fieldset>
  );
};
