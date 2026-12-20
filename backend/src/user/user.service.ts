import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { PrismaService } from '../prisma.service';

@Injectable()
export class UserService {
  constructor(private prisma: PrismaService) {}

  createInitialRsvp(): Promise<void> {
    return Promise.reject(
      new HttpException(
        'rsvp is not enabled at this moment',
        HttpStatus.BAD_REQUEST,
      ),
    );
  }

  completeRsvp(): Promise<{ rafflePosition: number }> {
    return Promise.reject(
      new HttpException(
        'rsvp is not enabled at this moment',
        HttpStatus.BAD_REQUEST,
      ),
    );
  }

  getRsvpCount(): Promise<{ count: number }> {
    return Promise.resolve({ count: 0 });
  }

  async verifyStickerToken(
    token: string,
  ): Promise<{ valid: boolean; email?: string; rsvpNumber?: number }> {
    if (!token) {
      throw new HttpException('Token is required', HttpStatus.BAD_REQUEST);
    }

    try {
      const stickerToken = await this.prisma.stickerToken.findUnique({
        where: { token },
      });

      if (!stickerToken) {
        return { valid: false };
      }

      if (stickerToken.isUsed) {
        return { valid: false };
      }

      await this.prisma.stickerToken.update({
        where: { token },
        data: {
          isUsed: true,
          usedAt: new Date(),
        },
      });

      return {
        valid: true,
        email: stickerToken.email,
        rsvpNumber: stickerToken.rsvpNumber,
      };
    } catch (error) {
      console.error('Error verifying sticker token:', error);
      if (error instanceof HttpException) {
        throw error;
      }
      throw new HttpException(
        'Internal server error',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
