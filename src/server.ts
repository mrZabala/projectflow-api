import dotenv from 'dotenv';
import { app } from './app';
import { testDbConnection } from './config/db';

dotenv.config();
const PORT = Number(process.env.PORT || 4000);

async function bootstrap() {
  await testDbConnection();
  app.listen(PORT, () => {
    console.log(`🚀 API corriendo en http://localhost:${PORT}`);
    console.log(`📚 Swagger UI en http://localhost:${PORT}/api-docs`);
  });
}

bootstrap();
