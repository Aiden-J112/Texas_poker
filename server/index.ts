import { createPokerServer } from './createPokerServer';

const { server } = createPokerServer();
const PORT = Number(process.env.PORT) || 3000;
server.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
