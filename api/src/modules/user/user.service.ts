import bcrypt from 'bcrypt';
import { signAccessToken } from '../../lib/auth/jwt';
import type { Database } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import { AuditAction } from '../audit/audit.model';
import type { AuditWriter } from '../audit/audit.service';
import { WalletRepository } from '../wallet/wallet.repo';
import {
  BlockUserDTOType,
  LoginDTOType,
  RegisterUserDTOType,
  UserDTO,
} from './user.dto';
import {
  Role,
  User,
  UserStatus,
  VerificationLevel,
} from './user.model';
import { UserRepository } from './user.repository';

// Postgres error code for a unique-constraint violation.
const UNIQUE_VIOLATION = '23505';

export class UserService {
  private readonly SALT_ROUNDS = 12;

  constructor(
    private readonly userRepository: UserRepository,
    private readonly walletRepository: WalletRepository,
    private readonly database: Pick<Database, 'transaction'>,
    private readonly auditWriter?: AuditWriter,
  ) {}

  // Convert database User into a safe response DTO (no password hash).
  private toUserDTO(user: User): UserDTO {
    return {
      id: user.id,
      nationalId: user.national_id,
      fullName: user.full_name,
      phoneNumber: user.phone_number,
      email: user.email,
      role: user.role,
      verificationLevel: user.verification_level,
      status: user.status,
      blockedUntil: user.blocked_until,
      blockReason: user.block_reason,
      createdAt: user.created_at,
      updatedAt: user.updated_at,
    };
  }

  // Register a new customer and create their empty wallet (FR-1).
  // Both inserts use the same transaction client: if either fails,
  // neither the user nor the wallet is saved.
  async register(data: RegisterUserDTOType): Promise<UserDTO> {
    const passwordHash = await bcrypt.hash(data.password, this.SALT_ROUNDS);

    try {
      const user = await this.database.transaction(async (client) => {
        const createdUser = await this.userRepository.createUser(
          {
            national_id: data.nationalId,
            full_name: data.fullName,
            phone_number: data.phoneNumber,
            email: data.email,
            password_hash: passwordHash,
          },
          client,
        );

        await this.walletRepository.createWallet(createdUser.id, client);

        return createdUser;
      });

      return this.toUserDTO(user);
    } catch (err) {
      if ((err as { code?: string }).code === UNIQUE_VIOLATION) {
        throw new AppError(
          'Email, phone number, or national ID is already registered',
          409,
        );
      }
      throw err;
    }
  }

  // Login. Returns the user plus a JWT access token; the client sends
  // the token back as "Authorization: Bearer <token>" on later requests.
  async login(
    data: LoginDTOType,
  ): Promise<{ user: UserDTO; accessToken: string }> {
    const user = await this.userRepository.findByEmail(data.email);

    if (!user) {
      throw new AppError('Invalid email or password', 401);
    }

    const isPasswordValid = await bcrypt.compare(
      data.password,
      user.password_hash,
    );

    if (!isPasswordValid) {
      throw new AppError('Invalid email or password', 401);
    }

    if (user.status === UserStatus.Blocked) {
      const blockExpired =
        user.blocked_until !== null &&
        new Date(user.blocked_until).getTime() <= Date.now();

      if (!blockExpired) {
        throw new AppError('This account is blocked', 403);
      }

      // Temporary block has expired: clear it and let the user in.
      const unblocked = await this.userRepository.unblockUser(user.id);
      const activeUser = unblocked ?? user;
      return {
        user: this.toUserDTO(activeUser),
        accessToken: signAccessToken(activeUser),
      };
    }

    return {
      user: this.toUserDTO(user),
      accessToken: signAccessToken(user),
    };
  }

  // Get one user by ID.
  async getUserById(userId: string): Promise<UserDTO> {
    const user = await this.userRepository.findById(userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    return this.toUserDTO(user);
  }

  private requireAuditWriter(): AuditWriter {
    if (!this.auditWriter) {
      throw new AppError('Audit log is not configured', 500, false);
    }
    return this.auditWriter;
  }

  // Upgrade a customer to verified level (FR-2). FR-25: the audit row
  // is written in the same transaction as the upgrade.
  async upgradeVerification(
    actor: { id: string; role: string },
    userId: string,
  ): Promise<UserDTO> {
    const auditWriter = this.requireAuditWriter();
    const user = await this.userRepository.findById(userId);
    if (!user) throw new AppError('User not found', 404);
    if (user.role !== Role.Customer) {
      throw new AppError('Only customers can be upgraded', 409);
    }
    if (user.verification_level === VerificationLevel.Verified) {
      throw new AppError('User is already verified', 409);
    }
    const updatedUser = await this.database.transaction(async (client) => {
      const updated = await this.userRepository.updateVerificationLevel(
        userId,
        VerificationLevel.Verified,
        client,
      );
      if (!updated) throw new AppError('User could not be upgraded', 409);
      await auditWriter.record(client, {
        actorId: actor.id,
        actorRole: actor.role,
        action: AuditAction.UserVerificationUpgraded,
        entityType: 'user',
        entityReference: userId,
        amount: null,
        reason: null,
        metadata: {
          before: { verificationLevel: user.verification_level },
          after: { verificationLevel: updated.verification_level },
        },
      });
      return updated;
    });
    return this.toUserDTO(updatedUser);
  }

  // Block a user (support action), audited atomically (FR-25).
  async blockUser(
    actor: { id: string; role: string },
    userId: string,
    data: BlockUserDTOType,
  ): Promise<UserDTO> {
    const auditWriter = this.requireAuditWriter();
    const blockedUntil = data.blockedUntil
      ? new Date(data.blockedUntil)
      : null;
    const updatedUser = await this.database.transaction(async (client) => {
      const updated = await this.userRepository.blockUser(
        userId,
        data.reason,
        blockedUntil,
        client,
      );
      if (!updated) throw new AppError('User not found', 404);
      await auditWriter.record(client, {
        actorId: actor.id,
        actorRole: actor.role,
        action: AuditAction.UserBlocked,
        entityType: 'user',
        entityReference: userId,
        amount: null,
        reason: data.reason,
        metadata: {
          blockedUntil: blockedUntil?.toISOString() ?? null,
        },
      });
      return updated;
    });
    return this.toUserDTO(updatedUser);
  }

  // Unblock a user (support action), audited atomically (FR-25).
  async unblockUser(
    actor: { id: string; role: string },
    userId: string,
  ): Promise<UserDTO> {
    const auditWriter = this.requireAuditWriter();
    const updatedUser = await this.database.transaction(async (client) => {
      const updated = await this.userRepository.unblockUser(userId, client);
      if (!updated) throw new AppError('User not found', 404);
      await auditWriter.record(client, {
        actorId: actor.id,
        actorRole: actor.role,
        action: AuditAction.UserUnblocked,
        entityType: 'user',
        entityReference: userId,
        amount: null,
        reason: null,
        metadata: {},
      });
      return updated;
    });
    return this.toUserDTO(updatedUser);
  }
}
