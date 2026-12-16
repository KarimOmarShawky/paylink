import { Pool } from 'pg';
import { DbExecutor } from '../../lib/db';
import {
  Role,
  User,
  UserStatus,
  VerificationLevel,
} from './user.model';

// Every query returns the same columns, so they live in one place.
// Only this constant is interpolated into SQL; all values are bound
// as $1, $2, ... parameters.
const USER_COLUMNS = `
  id,
  national_id,
  full_name,
  phone_number,
  email,
  password_hash,
  role,
  verification_level,
  status,
  blocked_until,
  block_reason,
  created_at,
  updated_at
`;

export class UserRepository {
  constructor(private readonly db: Pool) {}

  // Create a new customer. Role, verification level and status
  // come from the database defaults: customer / basic / active.
  async createUser(
    data: {
      national_id: string;
      full_name: string;
      phone_number: string;
      email: string;
      password_hash: string;
    },
    executor: DbExecutor = this.db,
  ): Promise<User> {
    const query = `
      INSERT INTO users (
        national_id,
        full_name,
        phone_number,
        email,
        password_hash
      )
      VALUES ($1, $2, $3, $4, $5)
      RETURNING ${USER_COLUMNS}
    `;

    const values = [
      data.national_id,
      data.full_name,
      data.phone_number,
      data.email,
      data.password_hash,
    ];

    const result = await executor.query<User>(query, values);

    const user = result.rows[0];

    if (!user) {
      throw new Error('Failed to create user');
    }

    return user;
  }

  // Find a user by email (used during login)
  async findByEmail(email: string): Promise<User | null> {
    const query = `
      SELECT ${USER_COLUMNS}
      FROM users
      WHERE email = $1
      LIMIT 1
    `;

    const result = await this.db.query<User>(query, [email]);

    return result.rows[0] ?? null;
  }

  // Find a user by ID
  async findById(id: string): Promise<User | null> {
    const query = `
      SELECT ${USER_COLUMNS}
      FROM users
      WHERE id = $1
      LIMIT 1
    `;

    const result = await this.db.query<User>(query, [id]);

    return result.rows[0] ?? null;
  }

  // Upgrade a customer to verified. Returns null when the user does
  // not exist, is not a customer, or is already at that level;
  // the service checks first so it can give the exact reason.
  async updateVerificationLevel(
    id: string,
    level: VerificationLevel,
    executor: DbExecutor = this.db,
  ): Promise<User | null> {
    const query = `
      UPDATE users
      SET
        verification_level = $1,
        updated_at = NOW()
      WHERE
        id = $2
        AND role = $3
        AND verification_level <> $1
      RETURNING ${USER_COLUMNS}
    `;

    const values = [level, id, Role.Customer];

    const result = await executor.query<User>(query, values);

    return result.rows[0] ?? null;
  }

  // Block a user
  async blockUser(
    id: string,
    reason: string,
    blockedUntil: Date | null,
    executor: DbExecutor = this.db,
  ): Promise<User | null> {
    const query = `
      UPDATE users
      SET
        status = $1,
        block_reason = $2,
        blocked_until = $3,
        updated_at = NOW()
      WHERE id = $4
      RETURNING ${USER_COLUMNS}
    `;

    const values = [UserStatus.Blocked, reason, blockedUntil, id];

    const result = await executor.query<User>(query, values);

    return result.rows[0] ?? null;
  }

  // Unblock a user
  async unblockUser(id: string, executor: DbExecutor = this.db): Promise<User | null> {
    const query = `
      UPDATE users
      SET
        status = $1,
        block_reason = NULL,
        blocked_until = NULL,
        updated_at = NOW()
      WHERE id = $2
      RETURNING ${USER_COLUMNS}
    `;

    const values = [UserStatus.Active, id];

    const result = await executor.query<User>(query, values);

    return result.rows[0] ?? null;
  }
}
