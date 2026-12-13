import { prisma } from '../../config/database.js';
import type { CreateAddressInput, UpdateAddressInput } from './addresses.schema.js';

export class AddressesService {
  async getAddresses(userId: string, limit = 50) {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    return prisma.userAddress.findMany({
      where: { userId },
      take: safeLimit,
      orderBy: { createdAt: 'desc' },
    });
  }

  async createAddress(userId: string, input: CreateAddressInput) {
    return prisma.$transaction(async (tx) => {
      if (input.isDefault) {
        await tx.userAddress.updateMany({
          where: { userId, isDefault: true },
          data: { isDefault: false },
        });
      }

      // If this is the user's first address, make it default regardless
      const count = await tx.userAddress.count({ where: { userId } });
      const isDefault = count === 0 ? true : input.isDefault;

      return tx.userAddress.create({
        data: {
          ...input,
          isDefault,
          userId,
        },
      });
    });
  }

  async updateAddress(userId: string, addressId: string, input: UpdateAddressInput) {
    return prisma.$transaction(async (tx) => {
      const address = await tx.userAddress.findFirst({
        where: { id: addressId, userId },
      });

      if (!address) {
        throw { statusCode: 404, code: 'NOT_FOUND', message: 'Address not found' };
      }

      if (input.isDefault) {
        await tx.userAddress.updateMany({
          where: { userId, isDefault: true },
          data: { isDefault: false },
        });
      }

      return tx.userAddress.update({
        where: { id: addressId },
        data: input,
      });
    });
  }

  async deleteAddress(userId: string, addressId: string) {
    const address = await prisma.userAddress.findFirst({
      where: { id: addressId, userId },
    });

    if (!address) {
      throw { statusCode: 404, code: 'NOT_FOUND', message: 'Address not found' };
    }

    await prisma.userAddress.delete({
      where: { id: addressId },
    });

    return { message: 'Address deleted successfully' };
  }
}

export const addressesService = new AddressesService();
