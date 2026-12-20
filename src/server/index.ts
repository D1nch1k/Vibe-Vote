import path from 'node:path';
import { createApp } from './app';

const port = Number(process.env.PORT) || 3001;
const storePath = path.resolve(process.cwd(), 'data/store.json');

const app = createApp(storePath);

app.listen(port, () => {
  console.log(`VibeVote API listening on http://localhost:${port}`);
});
