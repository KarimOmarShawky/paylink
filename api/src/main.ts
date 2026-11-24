import { createApp } from './app';

const port = Number(process.env.PORT) || 3000;

createApp().listen(port, () => {
  console.log(`PayLink API listening on port ${port}`);
});
