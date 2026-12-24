import type {
  AuthResponse,
  LoginPayload,
  MeResponse,
  RegisterPayload,
} from '../types/auth';
import { apiFetch } from './api';

export async function registerCustomerApi(
  payload: RegisterPayload,
): Promise<AuthResponse> {
  return apiFetch<AuthResponse>('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: payload.name,
      email: payload.email,
      password: payload.password,
    }),
  });
}

export async function loginCustomerApi(
  payload: LoginPayload,
): Promise<AuthResponse> {
  return apiFetch<AuthResponse>('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: payload.email,
      password: payload.password,
    }),
  });
}

export async function logoutCustomerApi(): Promise<{ loggedOut: boolean }> {
  return apiFetch<{ loggedOut: boolean }>('/api/auth/logout', {
    method: 'POST',
  });
}

export async function fetchCurrentUserApi(
  signal?: AbortSignal,
): Promise<MeResponse> {
  return apiFetch<MeResponse>('/api/auth/me', {
    method: 'GET',
    signal,
  });
}
