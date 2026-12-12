// macOS window chrome geometry (W02-08, spec/v2/workstreams/W02-shell.md §5.4).
//
// The web app's top bar is 56 CSS px tall (the kit's h-14), so its centre
// line is at 28 CSS px. Zoom scales the page but not the traffic lights, so
// at zoom z the centre line sits at 28·z window px. The lights' y is the top
// of the buttons: their centre on that line is y = round(28·z − h/2) for
// buttons h px tall (14 on current macOS; W03-31 M-04 measures it on Brody's
// Mac, and a different height changes only the constant).

export const TOP_BAR_CSS_HEIGHT = 56;
export const TRAFFIC_LIGHT_X = 18;
export const TRAFFIC_LIGHT_BUTTON_HEIGHT = 14;

export function trafficLights(zoom = 1, buttonHeight = TRAFFIC_LIGHT_BUTTON_HEIGHT): { x: number; y: number } {
  return { x: TRAFFIC_LIGHT_X, y: Math.round((TOP_BAR_CSS_HEIGHT / 2) * zoom - buttonHeight / 2) };
}
