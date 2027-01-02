import { buildViewer } from './standalone-view.mjs';
await buildViewer({
  entry: 'PinReviewDesk.tsx',
  name: 'WraithPinReview',
  title: 'Link recording review',
  output: 'artifacts/diagnostics/WRAITH-Trace.html',
});
