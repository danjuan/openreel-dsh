export interface TourStep {
  id: string;
  target: string | null;
  title: string;
  description: string;
  position: "center" | "top" | "bottom" | "left" | "right";
}

export const TOUR_STEPS: TourStep[] = [
  {
    id: "welcome",
    target: null,
    title: "Welcome to OpenReel",
    description:
      "Use the top bar to import media, save your draft, and export the timeline.",
    position: "center",
  },
  {
    id: "assets",
    target: "[data-tour='assets']",
    title: "Media and Creative Tools",
    description:
      "Open Media to add clips, text, graphics, effects, and transitions.",
    position: "right",
  },
  {
    id: "timeline",
    target: "[data-tour='timeline']",
    title: "Timeline",
    description:
      "Arrange clips on tracks, trim edges, split selections, and use the zoom controls on the right side of the timeline bar.",
    position: "top",
  },
  {
    id: "preview",
    target: "[data-tour='preview']",
    title: "Player",
    description:
      "The center player shows the current frame and playback controls. Crop, fit, and review changes here before export.",
    position: "left",
  },
  {
    id: "inspector",
    target: "[data-tour='inspector']",
    title: "Inspector",
    description:
      "Select a clip to edit its properties. Transform, color, effects, speed, and animation controls appear here.",
    position: "left",
  },
  {
    id: "complete",
    target: null,
    title: "You're Ready",
    description:
      "Save your draft before closing the editor or editing in chat.",
    position: "center",
  },
];
