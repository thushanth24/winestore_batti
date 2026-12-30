import { SupabaseClient, PostgrestResponse, PostgrestSingleResponse } from '@supabase/supabase-js';

type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

declare module '@supabase/supabase-js' {
  interface SupabaseClient {
    rpc<T = any>(
      fn: 'insert_sales_records',
      params: {
        p_sales_data: Array<{
          product_id: string;
          quantity: number;
          revenue: number;
          sale_date: string;
        }>;
      }
    ): Promise<PostgrestResponse<T>>;
    
    rpc<T = any>(
      fn: 'handle_damage_report',
      params: {
        damage_data: Array<{
          product_id: string;
          quantity: number;
          reason: string;
          damage_date?: string;
          created_by?: string;
        }>;
      }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = any>(
      fn: 'admin_set_staff_pin',
      params: { p_user_id: string; p_pin: string }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = any>(
      fn: 'admin_clear_staff_pin',
      params: { p_user_id: string }
    ): Promise<PostgrestResponse<T>>;

    rpc<T>(fn: 'manager_list_staff_accounts', params: Record<string, never>): Promise<PostgrestResponse<T>>;

    rpc(
      fn: 'manager_manage_staff_account',
      params: { p_target_id: string; p_action: 'update' | 'activate' | 'deactivate'; p_full_name?: string }
    ): Promise<PostgrestResponse<never>>;

    rpc(
      fn: 'manager_manage_staff_pin',
      params: { p_target_id: string; p_pin: string | null; p_current_pin?: string }
    ): Promise<PostgrestSingleResponse<string>>;

    rpc<T = { email: string }>(
      fn: 'resolve_pin_login',
      params: { p_pin: string }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = string>(
      fn: 'pos_create_sale',
      params: {
        p_items: Array<{
          product_id: string;
          quantity: number;
          unit_price: number;
        }>;
        p_cash_received?: number | null;
        p_credit_customer_id?: string | null;
        p_bottles?: Array<{
          type: string;
          unit: string;
          quantity: number;
        }>;
      }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = string>(
      fn: 'pos_create_return',
      params: {
        p_items: Array<{
          product_id: string;
          quantity: number;
          unit_price: number;
        }>;
      }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = string>(
      fn: 'pos_create_bottle_purchase',
      params: {
        p_bottles: Array<{
          type: string;
          unit: string;
          quantity: number;
        }>;
      }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = string>(
      fn: 'pos_create_exchange',
      params: {
        p_sale_items: Array<{ product_id: string; quantity: number; unit_price: number }>;
        p_return_items: Array<{ product_id: string; quantity: number; unit_price: number }>;
        p_cash_received?: number | null;
        p_credit_customer_id?: string | null;
        p_bottles?: Array<{ type: string; unit: string; quantity: number }>;
      }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = string>(
      fn: 'pos_request_credit_sale',
      params: {
        p_sale_items: Array<{ product_id: string; quantity: number; unit_price: number }>;
        p_discount_amount: number;
        p_return_items?: Array<{ product_id: string; quantity: number; unit_price: number }>;
        p_bottles?: Array<{ type: string; unit: string; quantity: number }>;
      }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = string>(
      fn: 'pos_sync_exchange_operation',
      params: {
        p_client_operation_id: string;
        p_sale_items: Array<{ product_id: string; quantity: number; unit_price: number }>;
        p_return_items: Array<{ product_id: string; quantity: number; unit_price: number }>;
        p_bottles: Array<{ type: string; unit: string; quantity: number; unit_price: number }>;
        p_discount_amount: number;
        p_cash_received?: number | null;
        p_created_at: string;
      }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = string>(
      fn: 'pos_sync_cash_operation',
      params: {
        p_client_operation_id: string;
        p_kind: 'sale' | 'return' | 'bottle_purchase';
        p_items: Array<{
          product_id: string;
          quantity: number;
          unit_price: number;
        }>;
        p_bottles: Array<{
          type: string;
          unit: string;
          quantity: number;
          unit_price: number;
        }>;
        p_discount_amount: number;
        p_cash_received?: number | null;
        p_created_at: string;
      }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = string>(
      fn: 'pos_sync_damage_operation',
      params: {
        p_client_operation_id: string;
        p_items: Array<{
          product_id: string;
          quantity: number;
          unit_price: number;
        }>;
        p_created_at: string;
      }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = { type: string; unit: string; price: number }>(
      fn: 'pos_get_bottle_prices',
      params?: Record<string, never>
    ): Promise<PostgrestResponse<T>>;

    rpc<T = any>(
      fn: 'manager_confirm_sale',
      params: {
        p_transaction_id: string;
        p_payments: Array<{ method: 'cash' | 'seylan' | 'dfcc' | 'credit'; amount: number }>;
      }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = any>(
      fn: 'manager_confirm_even_exchange',
      params: { p_transaction_id: string }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = any>(
      fn: 'manager_approve_credit_sale',
      params: { p_transaction_id: string }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = unknown>(
      fn: 'manager_get_business_day_status',
      params?: Record<string, never>
    ): Promise<PostgrestResponse<T>>;

    rpc<T = any>(
      fn: 'manager_cancel_sale',
      params: { p_transaction_id: string }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = number>(
      fn: 'save_stock_update_draft',
      params: {
        p_update_date: string;
        p_session_label: string;
        p_items: Array<{ product_id: string; actual_stock: number }>;
      }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = number>(
      fn: 'approve_stock_updates',
      params: { p_update_date: string; p_session_label: string }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = unknown>(
      fn: 'pos_monitor_heartbeat',
      params: Record<string, unknown>
    ): Promise<PostgrestResponse<T>>;

    rpc<T = unknown>(
      fn: 'pos_monitor_report_error',
      params: Record<string, unknown>
    ): Promise<PostgrestResponse<T>>;

    rpc<T = unknown>(
      fn: 'pos_monitor_hold_operation',
      params: Record<string, unknown>
    ): Promise<PostgrestResponse<T>>;

    rpc<T = unknown>(
      fn: 'pos_monitor_get_held_commands',
      params: { p_device_id: string }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = unknown>(
      fn: 'pos_monitor_ack_held_action',
      params: { p_operation_id: string; p_outcome: 'retrying' | 'cancelled' }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = unknown>(
      fn: 'pos_monitor_resolve_held_operation',
      params: { p_operation_id: string; p_outcome: 'synced' }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = unknown>(
      fn: 'admin_get_pos_monitoring',
      params: { p_error_limit?: number }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = unknown>(
      fn: 'admin_resolve_pos_error',
      params: { p_error_id: number }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = unknown>(
      fn: 'admin_manage_held_pos_operation',
      params: { p_operation_id: string; p_action: 'retry' | 'cancel' }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = unknown>(
      fn: 'admin_register_official_pos_device',
      params: { p_user_id: string; p_device_id: string; p_terminal_label: string }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = string>(
      fn: 'manager_create_credit_customer',
      params: {
        p_name: string;
        p_phone?: string | null;
        p_credit_limit?: number | null;
      }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = string>(
      fn: 'manager_record_credit_payment',
      params: {
        p_customer_id: string;
        p_payments: Array<{
          method: 'cash' | 'seylan' | 'dfcc';
          amount: number;
        }>;
        p_note?: string | null;
      }
    ): Promise<PostgrestResponse<T>>;

    rpc<T = unknown>(fn: 'pos_complete_operation', params: Record<string, unknown>): Promise<PostgrestResponse<T>> & {
      abortSignal(signal: AbortSignal): Promise<PostgrestResponse<T>>;
    };
    rpc<T = unknown>(fn: 'register_pos_terminal', params: Record<string, unknown>): Promise<PostgrestResponse<T>>;
    rpc<T = unknown>(fn: 'get_active_cashier_session', params: Record<string, unknown>): Promise<PostgrestResponse<T>>;
    rpc<T = unknown>(fn: 'open_cashier_session', params: Record<string, unknown>): Promise<PostgrestResponse<T>>;
    rpc<T = string>(fn: 'get_cashier_drawer_day_status'): Promise<PostgrestSingleResponse<T>>;
    rpc<T = number>(fn: 'get_assigned_opening_cash'): Promise<PostgrestSingleResponse<T>>;
    rpc<T = unknown>(fn: 'save_daily_cash_distribution', params: { p_date: string; p_deposit: number; p_allocations: Record<string, number> }): Promise<PostgrestSingleResponse<T>>;
    rpc<T = unknown>(fn: 'record_cash_movement', params: Record<string, unknown>): Promise<PostgrestResponse<T>>;
    rpc<T = unknown>(fn: 'cashier_session_expected_cash', params: Record<string, unknown>): Promise<PostgrestResponse<T>>;
    rpc<T = unknown>(fn: 'close_cashier_session', params: Record<string, unknown>): Promise<PostgrestResponse<T>>;
    rpc<T = unknown>(fn: 'close_cashier_session_with_count', params: { p_session_id: string; p_terminal_id: string; p_counts: Record<string, number> }): Promise<PostgrestSingleResponse<T>>;
    rpc<T = unknown>(fn: 'confirm_day_closing_drawer', params: { p_date: string; p_session_id: string; p_counts: Record<string, number> }): Promise<PostgrestSingleResponse<T>>;
    rpc<T = unknown>(fn: 'reconcile_cashier_session', params: Record<string, unknown>): Promise<PostgrestResponse<T>>;
    rpc<T = boolean>(fn: 'manager_catalog_unlocked'): Promise<PostgrestSingleResponse<T>>;
    rpc<T = string>(fn: 'unlock_manager_catalog', params: { p_pin: string }): Promise<PostgrestSingleResponse<T>>;
    rpc<T = number>(fn: 'record_manual_sales', params: Record<string, unknown>): Promise<PostgrestSingleResponse<T>>;
    rpc<T = unknown>(fn: 'get_restorable_manual_sales', params: { p_date: string }): Promise<PostgrestSingleResponse<T>>;
    rpc<T = number>(fn: 'restore_manual_sales', params: Record<string, unknown>): Promise<PostgrestSingleResponse<T>>;
    rpc<T = unknown>(fn: 'reverse_completed_transaction', params: Record<string, unknown>): Promise<PostgrestResponse<T>>;
    rpc<T = string>(fn: 'correct_pos_transaction', params: Record<string, unknown>): Promise<PostgrestSingleResponse<T>>;
    rpc<T = unknown>(fn: 'configure_audit_retention', params: Record<string, unknown>): Promise<PostgrestResponse<T>>;
    rpc<T = unknown>(fn: 'pos_monitor_heartbeat_v2', params: Record<string, unknown>): Promise<PostgrestResponse<T>>;
    rpc<T = unknown>(fn: 'cashier_record_credit_payment', params: Record<string, unknown>): Promise<PostgrestResponse<T>>;
    rpc<T = unknown>(fn: 'pos_sync_damage_operation_v2', params: Record<string, unknown>): Promise<PostgrestResponse<T>> & {
      abortSignal(signal: AbortSignal): Promise<PostgrestResponse<T>>;
    };
  }
}
