import mongoose from "mongoose";
import { env } from "./config/env";
import { Barber } from "./modules/barbers/models/barber.model";
import { Booking } from "./modules/bookings/models/booking.model";
import { Service } from "./modules/services/models/service.model";
import { getBrazilianDayStart } from "./shared/utils/timezone";

async function generateTestData() {
  try {
    // 1. GARANTIR CONEXÃO ANTES DE OPERAR
    console.log("⏳ Conectando ao MongoDB...");
    await mongoose.connect(env.MONGODB_URI);
    console.log("✅ Conectado com sucesso.");

    // 2. Busca barbeiros e serviços existentes
    const barbers = await Barber.find({ isActive: true });
    const services = await Service.find({ isActive: true });

    if (barbers.length === 0 || services.length === 0) {
      console.log(
        "❌ É necessário ter ao menos um barbeiro e um serviço cadastrados no banco.",
      );
      return;
    }

    const today = getBrazilianDayStart();
    const testBookings = [];

    // 3. Gera agendamentos para cada barbeiro
    console.log(`📊 Gerando dados para ${barbers.length} barbeiros...`);

    for (const barber of barbers) {
      const slotsPerDay = 24; // 8:00 às 20:00 (12h * 2 slots/h)
      const startHour = 8;

      for (let i = 0; i < 200; i++) {
        // Calcula o deslocamento de dias e o slot dentro do dia
        const dayOffset = Math.floor(i / slotsPerDay);
        const slotIndex = i % slotsPerDay;

        const hour = Math.floor(startHour + slotIndex * 0.5);
        const minutes = slotIndex % 2 === 0 ? "00" : "30";
        const timeStr = `${hour.toString().padStart(2, "0")}:${minutes}`;

        const bookingDate = new Date(today);
        bookingDate.setDate(today.getDate() + dayOffset);

        const randomService =
          services[Math.floor(Math.random() * services.length)];

        testBookings.push({
          customerName: `Cliente Teste ${i}`,
          customerPhone: `119${Math.floor(10000000 + Math.random() * 90000000)}`,
          barberId: barber._id,
          serviceId: randomService._id,
          date: bookingDate,
          time: timeStr,
          totalPrice: randomService.price,
          status: i % 5 === 0 ? "completed" : "confirmed",
          paymentStatus: i % 5 === 0 ? "paid" : "pending",
          createdAt: new Date(),
        });
      }
    }


    // 4. Inserção em massa (Bulk Insert)
    console.log(`🚀 Inserindo ${testBookings.length} agendamentos...`);
    await Booking.insertMany(testBookings);

    console.log("✅ Performance Test Data Ready!");
  } catch (error) {
    console.error("❌ Erro ao gerar dados:", error);
  } finally {
    await mongoose.connection.close();
    process.exit();
  }
}

generateTestData();
