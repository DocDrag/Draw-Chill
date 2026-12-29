import { scanlineFloodFill, type FloodFillParams } from './fill.ts';

interface FillWorkerRequest extends FloodFillParams {
  id: number;
}

self.onmessage = (event: MessageEvent<FillWorkerRequest>) => {
  const req = event.data;
  const result = scanlineFloodFill(req);
  self.postMessage({ id: req.id, ...result }, { transfer: [result.resultBuffer] });
};
