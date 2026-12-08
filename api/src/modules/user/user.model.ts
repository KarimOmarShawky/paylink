export enum Role {
    Customer = "customer",
    Agent = "agent",
    Support = "support",
    Admin = "admin",
}

export enum VerificationLevel {
    Basic = "basic",
    Verified = "verified",
}

export enum UserStatus {
    Active = "active",
    Blocked = "blocked",
}

export interface User {
    id: string;

    national_id: string;
    full_name: string;
    phone_number: string;
    email: string;

    password_hash: string;

    role: Role;
    verification_level: VerificationLevel;
    status: UserStatus;

    blocked_until: Date | null;
    block_reason: string | null;

    created_at: Date;
    updated_at: Date;
}