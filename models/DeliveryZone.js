import mongoose from 'mongoose';

export const KENYA_COUNTY_DEFAULT_FEES = [
  { county: 'Bomet', fee: 150 },
  { county: 'Kericho', fee: 200 },
  { county: 'Nairobi', fee: 250 },
  { county: 'Kiambu', fee: 300 },
  { county: 'Machakos', fee: 300 },
  { county: 'Kajiado', fee: 300 },
  { county: 'Nakuru', fee: 300 },
  { county: 'Narok', fee: 300 },
  { county: 'Nyamira', fee: 300 },
  { county: 'Kisii', fee: 300 },
  { county: 'Uasin Gishu', fee: 350 },
  { county: 'Nandi', fee: 350 },
  { county: 'Baringo', fee: 350 },
  { county: 'Elgeyo Marakwet', fee: 350 },
  { county: 'Trans Nzoia', fee: 350 },
  { county: 'Kisumu', fee: 350 },
  { county: 'Kakamega', fee: 350 },
  { county: 'Vihiga', fee: 350 },
  { county: 'Bungoma', fee: 350 },
  { county: 'Busia', fee: 350 },
  { county: 'Siaya', fee: 350 },
  { county: 'Homa Bay', fee: 350 },
  { county: 'Migori', fee: 350 },
  { county: 'Nyandarua', fee: 350 },
  { county: 'Nyeri', fee: 350 },
  { county: 'Kirinyaga', fee: 350 },
  { county: 'Muranga', fee: 350 },
  { county: 'Embu', fee: 350 },
  { county: 'Tharaka Nithi', fee: 350 },
  { county: 'Meru', fee: 350 },
  { county: 'Laikipia', fee: 350 },
  { county: 'Makueni', fee: 350 },
  { county: 'Kitui', fee: 350 },
  { county: 'Mombasa', fee: 400 },
  { county: 'Kilifi', fee: 400 },
  { county: 'Kwale', fee: 400 },
  { county: 'Taita Taveta', fee: 400 },
  { county: 'Isiolo', fee: 450 },
  { county: 'Samburu', fee: 450 },
  { county: 'West Pokot', fee: 450 },
  { county: 'Tana River', fee: 450 },
  { county: 'Lamu', fee: 500 },
  { county: 'Garissa', fee: 500 },
  { county: 'Marsabit', fee: 500 },
  { county: 'Turkana', fee: 500 },
  { county: 'Wajir', fee: 550 },
  { county: 'Mandera', fee: 550 }
];

const deliveryZoneSchema = new mongoose.Schema({
  county: {
    type: String,
    required: true,
    trim: true,
    index: true
  },
  area: {
    type: String,
    trim: true,
    default: null
  },
  fee: {
    type: Number,
    required: true,
    min: 0
  },
  isActive: {
    type: Boolean,
    default: true
  }
}, {
  timestamps: true
});

deliveryZoneSchema.index({ county: 1, area: 1 }, { unique: true });

export const seedDefaultDeliveryZones = async () => {
  const DeliveryZone = mongoose.models.DeliveryZone || mongoose.model('DeliveryZone', deliveryZoneSchema);
  const count = await DeliveryZone.countDocuments();
  if (count >= 47) return;

  const operations = KENYA_COUNTY_DEFAULT_FEES.map(({ county, fee }) => ({
    updateOne: {
      filter: { county, area: null },
      update: { $setOnInsert: { county, area: null, fee, isActive: true } },
      upsert: true
    }
  }));

  if (operations.length > 0) {
    await DeliveryZone.bulkWrite(operations, { ordered: false });
  }
};

const DeliveryZone = mongoose.models.DeliveryZone || mongoose.model('DeliveryZone', deliveryZoneSchema);

export default DeliveryZone;
