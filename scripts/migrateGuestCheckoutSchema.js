import dotenv from 'dotenv';
import connectDB from '../config/db.js';
import DeliveryZone, { seedDefaultDeliveryZones } from '../models/DeliveryZone.js';

dotenv.config();

const run = async () => {
  await connectDB();
  await seedDefaultDeliveryZones();
  const count = await DeliveryZone.countDocuments();
  console.log(`✅ DeliveryZone seeded successfully (${count} zones active).`);
  process.exit(0);
};

run().catch((err) => {
  console.error('❌ Migration/seeding failed:', err);
  process.exit(1);
});
