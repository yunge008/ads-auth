export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      ad_upload_agg_nz: {
        Row: {
          account_name: string
          clicks: number
          cost: number
          cost_usd: number
          country: string
          created_at: string
          creative_type: string
          currency: string
          gmv_usd: number
          gross_revenue: number
          id: string
          impressions: number
          month: string
          orders: number
          posted_at: string | null
          product_id: string
          rows_count: number
          upload_id: string
          usd_rate: number | null
          vid: string
        }
        ComputedFields: never
        Insert: {
          account_name?: string
          clicks?: number
          cost?: number
          cost_usd?: number
          country?: string
          created_at?: string
          creative_type?: string
          currency?: string
          gmv_usd?: number
          gross_revenue?: number
          id?: string
          impressions?: number
          month?: string
          orders?: number
          posted_at?: string | null
          product_id?: string
          rows_count?: number
          upload_id: string
          usd_rate?: number | null
          vid?: string
        }
        Update: {
          account_name?: string
          clicks?: number
          cost?: number
          cost_usd?: number
          country?: string
          created_at?: string
          creative_type?: string
          currency?: string
          gmv_usd?: number
          gross_revenue?: number
          id?: string
          impressions?: number
          month?: string
          orders?: number
          posted_at?: string | null
          product_id?: string
          rows_count?: number
          upload_id?: string
          usd_rate?: number | null
          vid?: string
        }
        Relationships: [
          {
            foreignKeyName: "ad_upload_agg_upload_id_fkey"
            columns: ["upload_id"]
            isOneToOne: false
            referencedRelation: "ad_uploads"
            referencedColumns: ["id"]
          },
        ]
      }
      ad_upload_agg_zero: {
        Row: {
          account_name: string
          country: string
          creative_type: string
          currency: string
          month: string
          posted_at: string | null
          product_id: string
          rows_count: number
          upload_id: string
          vid: string
        }
        ComputedFields: never
        Insert: {
          account_name?: string
          country?: string
          creative_type?: string
          currency?: string
          month?: string
          posted_at?: string | null
          product_id?: string
          rows_count?: number
          upload_id: string
          vid?: string
        }
        Update: {
          account_name?: string
          country?: string
          creative_type?: string
          currency?: string
          month?: string
          posted_at?: string | null
          product_id?: string
          rows_count?: number
          upload_id?: string
          vid?: string
        }
        Relationships: [
          {
            foreignKeyName: "ad_upload_agg_zero_upload_id_fkey"
            columns: ["upload_id"]
            isOneToOne: false
            referencedRelation: "ad_uploads"
            referencedColumns: ["id"]
          },
        ]
      }
      ad_upload_rows: {
        Row: {
          attr_bucket: string | null
          attr_match_type: string | null
          attr_source: string | null
          attr_staff: string | null
          authorization_type: string | null
          campaign_id: string
          campaign_name: string | null
          clicks: number | null
          cost: number
          created_at: string
          creative_type: string
          currency: string | null
          gross_revenue: number
          id: string
          impressions: number | null
          orders: number
          posted_at: string | null
          product_id: string
          roi: number | null
          row_no: number
          status: string | null
          tt_account_name: string
          upload_id: string
          vid: string
          video_title: string | null
        }
        ComputedFields: never
        Insert: {
          attr_bucket?: string | null
          attr_match_type?: string | null
          attr_source?: string | null
          attr_staff?: string | null
          authorization_type?: string | null
          campaign_id?: string
          campaign_name?: string | null
          clicks?: number | null
          cost?: number
          created_at?: string
          creative_type?: string
          currency?: string | null
          gross_revenue?: number
          id?: string
          impressions?: number | null
          orders?: number
          posted_at?: string | null
          product_id?: string
          roi?: number | null
          row_no: number
          status?: string | null
          tt_account_name?: string
          upload_id: string
          vid?: string
          video_title?: string | null
        }
        Update: {
          attr_bucket?: string | null
          attr_match_type?: string | null
          attr_source?: string | null
          attr_staff?: string | null
          authorization_type?: string | null
          campaign_id?: string
          campaign_name?: string | null
          clicks?: number | null
          cost?: number
          created_at?: string
          creative_type?: string
          currency?: string | null
          gross_revenue?: number
          id?: string
          impressions?: number | null
          orders?: number
          posted_at?: string | null
          product_id?: string
          roi?: number | null
          row_no?: number
          status?: string | null
          tt_account_name?: string
          upload_id?: string
          vid?: string
          video_title?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ad_upload_rows_upload_id_fkey"
            columns: ["upload_id"]
            isOneToOne: false
            referencedRelation: "ad_uploads"
            referencedColumns: ["id"]
          },
        ]
      }
      ad_uploads: {
        Row: {
          attributed_at: string | null
          country: string
          created_at: string
          file_name: string
          id: string
          month: string
          note: string | null
          period_end: string | null
          period_start: string | null
          row_count: number
          source: string
          status: string
          total_cost: number
          total_revenue: number
          updated_at: string
          uploaded_by: string | null
        }
        ComputedFields: never
        Insert: {
          attributed_at?: string | null
          country?: string
          created_at?: string
          file_name: string
          id?: string
          month?: string
          note?: string | null
          period_end?: string | null
          period_start?: string | null
          row_count?: number
          source?: string
          status?: string
          total_cost?: number
          total_revenue?: number
          updated_at?: string
          uploaded_by?: string | null
        }
        Update: {
          attributed_at?: string | null
          country?: string
          created_at?: string
          file_name?: string
          id?: string
          month?: string
          note?: string | null
          period_end?: string | null
          period_start?: string | null
          row_count?: number
          source?: string
          status?: string
          total_cost?: number
          total_revenue?: number
          updated_at?: string
          uploaded_by?: string | null
        }
        Relationships: []
      }
      advertiser_countries: {
        Row: {
          active: boolean
          advertiser_id: string
          advertiser_name: string | null
          country: string
          created_at: string
          shop_id: string | null
          shop_name: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          advertiser_id: string
          advertiser_name?: string | null
          country: string
          created_at?: string
          shop_id?: string | null
          shop_name?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          advertiser_id?: string
          advertiser_name?: string | null
          country?: string
          created_at?: string
          shop_id?: string | null
          shop_name?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      aff_order_days: {
        Row: {
          api_total: number | null
          day: string
          read_on: string
          shop_id: string
          stored: number | null
        }
        ComputedFields: never
        Insert: {
          api_total?: number | null
          day: string
          read_on: string
          shop_id: string
          stored?: number | null
        }
        Update: {
          api_total?: number | null
          day?: string
          read_on?: string
          shop_id?: string
          stored?: number | null
        }
        Relationships: []
      }
      aff_order_lines: {
        Row: {
          act_ads: number | null
          act_base: number | null
          act_comm: number | null
          act_partner: number | null
          ads_rate: number | null
          campaign_id: string | null
          content_id: string
          content_type: string | null
          created_at: string
          currency: string | null
          est_ads: number | null
          est_base: number | null
          est_comm: number | null
          est_partner: number | null
          fully_return: boolean
          handle: string
          open_id: string | null
          order_date: string
          order_id: string
          owner_bd: string | null
          partner_rate: number | null
          price: number | null
          product_id: string
          qty: number
          rate: number | null
          read_at: string
          seller_sku: string | null
          shop_id: string
          sku_id: string
          status: string | null
          tc_id: string | null
        }
        ComputedFields: never
        Insert: {
          act_ads?: number | null
          act_base?: number | null
          act_comm?: number | null
          act_partner?: number | null
          ads_rate?: number | null
          campaign_id?: string | null
          content_id?: string
          content_type?: string | null
          created_at: string
          currency?: string | null
          est_ads?: number | null
          est_base?: number | null
          est_comm?: number | null
          est_partner?: number | null
          fully_return?: boolean
          handle?: string
          open_id?: string | null
          order_date: string
          order_id: string
          owner_bd?: string | null
          partner_rate?: number | null
          price?: number | null
          product_id?: string
          qty?: number
          rate?: number | null
          read_at?: string
          seller_sku?: string | null
          shop_id: string
          sku_id: string
          status?: string | null
          tc_id?: string | null
        }
        Update: {
          act_ads?: number | null
          act_base?: number | null
          act_comm?: number | null
          act_partner?: number | null
          ads_rate?: number | null
          campaign_id?: string | null
          content_id?: string
          content_type?: string | null
          created_at?: string
          currency?: string | null
          est_ads?: number | null
          est_base?: number | null
          est_comm?: number | null
          est_partner?: number | null
          fully_return?: boolean
          handle?: string
          open_id?: string | null
          order_date?: string
          order_id?: string
          owner_bd?: string | null
          partner_rate?: number | null
          price?: number | null
          product_id?: string
          qty?: number
          rate?: number | null
          read_at?: string
          seller_sku?: string | null
          shop_id?: string
          sku_id?: string
          status?: string | null
          tc_id?: string | null
        }
        Relationships: []
      }
      app_accounts: {
        Row: {
          active: boolean
          created_at: string
          id: string
          is_admin: boolean
          must_change: boolean
          name: string
          passcode: string | null
          passcode_hash: string
          pwd_changed_at: string | null
          tab_permissions: string[]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          is_admin?: boolean
          must_change?: boolean
          name: string
          passcode?: string | null
          passcode_hash: string
          pwd_changed_at?: string | null
          tab_permissions?: string[]
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          is_admin?: boolean
          must_change?: boolean
          name?: string
          passcode?: string | null
          passcode_hash?: string
          pwd_changed_at?: string | null
          tab_permissions?: string[]
          updated_at?: string
        }
        Relationships: []
      }
      attr_margin: {
        Row: {
          ads: Json | null
          month: string
          orders: Json | null
          orders_at: string | null
          result: Json | null
          result_at: string | null
          run_id: string | null
          site: string
        }
        ComputedFields: never
        Insert: {
          ads?: Json | null
          month: string
          orders?: Json | null
          orders_at?: string | null
          result?: Json | null
          result_at?: string | null
          run_id?: string | null
          site: string
        }
        Update: {
          ads?: Json | null
          month?: string
          orders?: Json | null
          orders_at?: string | null
          result?: Json | null
          result_at?: string | null
          run_id?: string | null
          site?: string
        }
        Relationships: []
      }
      attr_unmatched_month: {
        Row: {
          account_name: string | null
          country: string
          gmv_all: number
          gmv_usd: number
          month: string
          name_norm: string
          run_id: string
        }
        ComputedFields: never
        Insert: {
          account_name?: string | null
          country: string
          gmv_all?: number
          gmv_usd: number
          month: string
          name_norm: string
          run_id: string
        }
        Update: {
          account_name?: string | null
          country?: string
          gmv_all?: number
          gmv_usd?: number
          month?: string
          name_norm?: string
          run_id?: string
        }
        Relationships: []
      }
      attr_view_cache: {
        Row: {
          built_at: string
          key: string
          payload: NonNullable<Json>
          sig: string
        }
        ComputedFields: never
        Insert: {
          built_at?: string
          key: string
          payload: NonNullable<Json>
          sig: string
        }
        Update: {
          built_at?: string
          key?: string
          payload?: NonNullable<Json>
          sig?: string
        }
        Relationships: []
      }
      attribution_batch_details: {
        Row: {
          active_days: number
          attr_bucket: string
          attr_logic: string | null
          attr_role: string | null
          attr_staff: string | null
          batch_id: string
          cost_original: number
          cost_usd: number
          country: string
          created_at: string
          creative_type: string
          currency: string
          default_owner: string | null
          gmv_usd: number
          gross_revenue_original: number
          handover_applied: boolean
          id: string
          month: string
          note: string | null
          orders: number
          performance_counted: boolean
          posted_at: string | null
          posted_at_source: string | null
          target_group_id: string | null
          tt_account_name: string
          usd_rate: number
          vid: string
        }
        ComputedFields: never
        Insert: {
          active_days?: number
          attr_bucket: string
          attr_logic?: string | null
          attr_role?: string | null
          attr_staff?: string | null
          batch_id: string
          cost_original?: number
          cost_usd?: number
          country?: string
          created_at?: string
          creative_type?: string
          currency?: string
          default_owner?: string | null
          gmv_usd?: number
          gross_revenue_original?: number
          handover_applied?: boolean
          id?: string
          month: string
          note?: string | null
          orders?: number
          performance_counted?: boolean
          posted_at?: string | null
          posted_at_source?: string | null
          target_group_id?: string | null
          tt_account_name?: string
          usd_rate?: number
          vid?: string
        }
        Update: {
          active_days?: number
          attr_bucket?: string
          attr_logic?: string | null
          attr_role?: string | null
          attr_staff?: string | null
          batch_id?: string
          cost_original?: number
          cost_usd?: number
          country?: string
          created_at?: string
          creative_type?: string
          currency?: string
          default_owner?: string | null
          gmv_usd?: number
          gross_revenue_original?: number
          handover_applied?: boolean
          id?: string
          month?: string
          note?: string | null
          orders?: number
          performance_counted?: boolean
          posted_at?: string | null
          posted_at_source?: string | null
          target_group_id?: string | null
          tt_account_name?: string
          usd_rate?: number
          vid?: string
        }
        Relationships: [
          {
            foreignKeyName: "attribution_batch_details_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "attribution_batches"
            referencedColumns: ["id"]
          },
        ]
      }
      attribution_batches: {
        Row: {
          completed_at: string | null
          config_snapshot: NonNullable<Json>
          created_by: string | null
          failure_reason: string | null
          id: string
          month: string
          started_at: string
          status: string
          trigger_source: string
        }
        ComputedFields: never
        Insert: {
          completed_at?: string | null
          config_snapshot?: NonNullable<Json>
          created_by?: string | null
          failure_reason?: string | null
          id?: string
          month: string
          started_at?: string
          status?: string
          trigger_source?: string
        }
        Update: {
          completed_at?: string | null
          config_snapshot?: NonNullable<Json>
          created_by?: string | null
          failure_reason?: string | null
          id?: string
          month?: string
          started_at?: string
          status?: string
          trigger_source?: string
        }
        Relationships: []
      }
      attribution_exclusion_rules: {
        Row: {
          country: string
          created_at: string
          created_by: string | null
          enabled: boolean
          handle_norm: string
          id: string
          nickname_norm: string
          note: string | null
          reason: string
          updated_at: string
          vid: string
        }
        ComputedFields: never
        Insert: {
          country?: string
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          handle_norm?: string
          id?: string
          nickname_norm?: string
          note?: string | null
          reason: string
          updated_at?: string
          vid?: string
        }
        Update: {
          country?: string
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          handle_norm?: string
          id?: string
          nickname_norm?: string
          note?: string | null
          reason?: string
          updated_at?: string
          vid?: string
        }
        Relationships: []
      }
      attribution_manual_decisions: {
        Row: {
          country: string
          created_at: string
          created_by: string | null
          creator_key: string
          decision: string
          effective_from: string
          effective_to: string | null
          enabled: boolean
          id: string
          reason: string | null
          scope: string
          staff_name: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          country: string
          created_at?: string
          created_by?: string | null
          creator_key: string
          decision: string
          effective_from: string
          effective_to?: string | null
          enabled?: boolean
          id?: string
          reason?: string | null
          scope?: string
          staff_name?: string | null
          updated_at?: string
        }
        Update: {
          country?: string
          created_at?: string
          created_by?: string | null
          creator_key?: string
          decision?: string
          effective_from?: string
          effective_to?: string | null
          enabled?: boolean
          id?: string
          reason?: string | null
          scope?: string
          staff_name?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      attribution_manual_rules: {
        Row: {
          created_at: string
          created_by: string | null
          enabled: boolean
          id: string
          reason: string | null
          role: string
          staff_name: string
          updated_at: string
          vid: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          reason?: string | null
          role: string
          staff_name: string
          updated_at?: string
          vid: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          reason?: string | null
          role?: string
          staff_name?: string
          updated_at?: string
          vid?: string
        }
        Relationships: []
      }
      attribution_review: {
        Row: {
          created_at: string
          default_resolution: string | null
          detail: Json | null
          first_seen_at: string
          id: string
          last_seen_at: string
          manual_bd: string | null
          manual_note: string | null
          review_key: string
          review_type: string
          status: string
          subject: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          default_resolution?: string | null
          detail?: Json | null
          first_seen_at?: string
          id?: string
          last_seen_at?: string
          manual_bd?: string | null
          manual_note?: string | null
          review_key: string
          review_type: string
          status?: string
          subject: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          default_resolution?: string | null
          detail?: Json | null
          first_seen_at?: string
          id?: string
          last_seen_at?: string
          manual_bd?: string | null
          manual_note?: string | null
          review_key?: string
          review_type?: string
          status?: string
          subject?: string
          updated_at?: string
        }
        Relationships: []
      }
      attribution_run_candidates: {
        Row: {
          account_name: string
          chunk_no: number
          country: string
          creative_type: string
          posted_at: string | null
          run_id: string
          seq: number
          vid: string
        }
        ComputedFields: never
        Insert: {
          account_name?: string
          chunk_no?: number
          country?: string
          creative_type?: string
          posted_at?: string | null
          run_id: string
          seq?: number
          vid?: string
        }
        Update: {
          account_name?: string
          chunk_no?: number
          country?: string
          creative_type?: string
          posted_at?: string | null
          run_id?: string
          seq?: number
          vid?: string
        }
        Relationships: [
          {
            foreignKeyName: "attribution_run_candidates_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "attribution_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      attribution_run_keys: {
        Row: {
          account_name: string
          bucket: string
          country: string
          creative_type: string
          handover_applied: boolean
          match_type: string | null
          part: number
          role: string | null
          run_id: string
          share_from: number
          share_to: number
          staff: string | null
          vid: string
        }
        ComputedFields: never
        Insert: {
          account_name?: string
          bucket?: string
          country?: string
          creative_type?: string
          handover_applied?: boolean
          match_type?: string | null
          part?: number
          role?: string | null
          run_id: string
          share_from?: number
          share_to?: number
          staff?: string | null
          vid?: string
        }
        Update: {
          account_name?: string
          bucket?: string
          country?: string
          creative_type?: string
          handover_applied?: boolean
          match_type?: string | null
          part?: number
          role?: string | null
          run_id?: string
          share_from?: number
          share_to?: number
          staff?: string | null
          vid?: string
        }
        Relationships: [
          {
            foreignKeyName: "attribution_run_keys_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "attribution_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      attribution_run_rows: {
        Row: {
          account_name: string
          bucket: string
          cost: number
          cost_usd: number
          country: string
          creative_type: string
          currency: string
          gmv_usd: number
          gross_revenue: number
          handover_applied: boolean
          has_rate: boolean
          id: string
          match_type: string | null
          month: string
          orders: number
          posted_at: string | null
          posted_at_source: string | null
          product_id: string
          role: string | null
          rows_count: number
          run_id: string
          staff: string | null
          vid: string
        }
        ComputedFields: never
        Insert: {
          account_name?: string
          bucket?: string
          cost?: number
          cost_usd?: number
          country?: string
          creative_type?: string
          currency?: string
          gmv_usd?: number
          gross_revenue?: number
          handover_applied?: boolean
          has_rate?: boolean
          id?: string
          match_type?: string | null
          month?: string
          orders?: number
          posted_at?: string | null
          posted_at_source?: string | null
          product_id?: string
          role?: string | null
          rows_count?: number
          run_id: string
          staff?: string | null
          vid?: string
        }
        Update: {
          account_name?: string
          bucket?: string
          cost?: number
          cost_usd?: number
          country?: string
          creative_type?: string
          currency?: string
          gmv_usd?: number
          gross_revenue?: number
          handover_applied?: boolean
          has_rate?: boolean
          id?: string
          match_type?: string | null
          month?: string
          orders?: number
          posted_at?: string | null
          posted_at_source?: string | null
          product_id?: string
          role?: string | null
          rows_count?: number
          run_id?: string
          staff?: string | null
          vid?: string
        }
        Relationships: [
          {
            foreignKeyName: "attribution_run_rows_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "attribution_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      attribution_run_state: {
        Row: {
          active_batch_id: string | null
          last_failure_at: string | null
          last_failure_reason: string | null
          last_success_at: string | null
          locked_until: string | null
          month: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active_batch_id?: string | null
          last_failure_at?: string | null
          last_failure_reason?: string | null
          last_success_at?: string | null
          locked_until?: string | null
          month: string
          updated_at?: string
        }
        Update: {
          active_batch_id?: string | null
          last_failure_at?: string | null
          last_failure_reason?: string | null
          last_success_at?: string | null
          locked_until?: string | null
          month?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "attribution_run_state_active_batch_id_fkey"
            columns: ["active_batch_id"]
            isOneToOne: false
            referencedRelation: "attribution_batches"
            referencedColumns: ["id"]
          },
        ]
      }
      attribution_runs: {
        Row: {
          agg_rows: number
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          id: string
          month: string
          raw_rows: number
          source: string
          staff_count: number
          started_at: string
          status: string
          summary: Json | null
          total_cost: number
          total_gmv: number
          total_orders: number
          triggered_by: string | null
          upload_count: number
        }
        ComputedFields: never
        Insert: {
          agg_rows?: number
          error?: string | null
          finished_at?: string | null
          heartbeat_at?: string | null
          id?: string
          month: string
          raw_rows?: number
          source?: string
          staff_count?: number
          started_at?: string
          status?: string
          summary?: Json | null
          total_cost?: number
          total_gmv?: number
          total_orders?: number
          triggered_by?: string | null
          upload_count?: number
        }
        Update: {
          agg_rows?: number
          error?: string | null
          finished_at?: string | null
          heartbeat_at?: string | null
          id?: string
          month?: string
          raw_rows?: number
          source?: string
          staff_count?: number
          started_at?: string
          status?: string
          summary?: Json | null
          total_cost?: number
          total_gmv?: number
          total_orders?: number
          triggered_by?: string | null
          upload_count?: number
        }
        Relationships: []
      }
      attribution_source_mode: {
        Row: {
          country: string
          month: string
          set_at: string
          set_by: string | null
          source: string
        }
        ComputedFields: never
        Insert: {
          country: string
          month: string
          set_at?: string
          set_by?: string | null
          source: string
        }
        Update: {
          country?: string
          month?: string
          set_at?: string
          set_by?: string | null
          source?: string
        }
        Relationships: []
      }
      attribution_whitelist: {
        Row: {
          action: string
          country: string
          created_at: string
          created_by: string | null
          dim: string
          enabled: boolean
          id: string
          match_key: string
          match_value: string
          month_from: string | null
          month_to: string | null
          reason: string | null
          staff_name: string
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          country?: string
          created_at?: string
          created_by?: string | null
          dim: string
          enabled?: boolean
          id?: string
          match_key: string
          match_value: string
          month_from?: string | null
          month_to?: string | null
          reason?: string | null
          staff_name: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          action?: string
          country?: string
          created_at?: string
          created_by?: string | null
          dim?: string
          enabled?: boolean
          id?: string
          match_key?: string
          match_value?: string
          month_from?: string | null
          month_to?: string | null
          reason?: string | null
          staff_name?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      authorize_cron_state: {
        Row: {
          created_at: string
          errors: NonNullable<Json>
          failed: number
          id: string
          last_run_at: string
          no_account: number
          note: string | null
          rounds: number
          success: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          errors?: NonNullable<Json>
          failed?: number
          id: string
          last_run_at?: string
          no_account?: number
          note?: string | null
          rounds?: number
          success?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          errors?: NonNullable<Json>
          failed?: number
          id?: string
          last_run_at?: string
          no_account?: number
          note?: string | null
          rounds?: number
          success?: number
          updated_at?: string
        }
        Relationships: []
      }
      authorize_log: {
        Row: {
          errors: NonNullable<Json>
          failed: number
          id: number
          logged_at: string
          no_account: number
          note: string | null
          source: string
          success: number
        }
        ComputedFields: never
        Insert: {
          errors?: NonNullable<Json>
          failed?: number
          id?: number
          logged_at?: string
          no_account?: number
          note?: string | null
          source?: string
          success?: number
        }
        Update: {
          errors?: NonNullable<Json>
          failed?: number
          id?: number
          logged_at?: string
          no_account?: number
          note?: string | null
          source?: string
          success?: number
        }
        Relationships: []
      }
      balance_alert_accounts: {
        Row: {
          advertiser_id: string
          advertiser_name: string | null
          avg_daily_spend: number | null
          balance: number | null
          balance_source: string | null
          checked_at: string | null
          currency: string | null
          daily: Json | null
          days_left: number | null
          enabled: boolean
          error: string | null
          last_alerted_at: string | null
          updated_at: string
          valid_days: number | null
          window_end: string | null
          window_start: string | null
        }
        ComputedFields: never
        Insert: {
          advertiser_id: string
          advertiser_name?: string | null
          avg_daily_spend?: number | null
          balance?: number | null
          balance_source?: string | null
          checked_at?: string | null
          currency?: string | null
          daily?: Json | null
          days_left?: number | null
          enabled?: boolean
          error?: string | null
          last_alerted_at?: string | null
          updated_at?: string
          valid_days?: number | null
          window_end?: string | null
          window_start?: string | null
        }
        Update: {
          advertiser_id?: string
          advertiser_name?: string | null
          avg_daily_spend?: number | null
          balance?: number | null
          balance_source?: string | null
          checked_at?: string | null
          currency?: string | null
          daily?: Json | null
          days_left?: number | null
          enabled?: boolean
          error?: string | null
          last_alerted_at?: string | null
          updated_at?: string
          valid_days?: number | null
          window_end?: string | null
          window_start?: string | null
        }
        Relationships: []
      }
      balance_alert_settings: {
        Row: {
          abnormal_ratio: number
          eco_device_at: string | null
          eco_device_id: string | null
          eco_sync_at: string | null
          eco_sync_count: number | null
          eco_sync_error: string | null
          eco_sync_error_at: string | null
          eco_token: string | null
          eco_token_exp: string | null
          feishu_chat_id: string | null
          feishu_chat_name: string | null
          id: number
          last_run_at: string | null
          last_run_summary: Json | null
          threshold_days: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          abnormal_ratio?: number
          eco_device_at?: string | null
          eco_device_id?: string | null
          eco_sync_at?: string | null
          eco_sync_count?: number | null
          eco_sync_error?: string | null
          eco_sync_error_at?: string | null
          eco_token?: string | null
          eco_token_exp?: string | null
          feishu_chat_id?: string | null
          feishu_chat_name?: string | null
          id?: number
          last_run_at?: string | null
          last_run_summary?: Json | null
          threshold_days?: number
          updated_at?: string
        }
        Update: {
          abnormal_ratio?: number
          eco_device_at?: string | null
          eco_device_id?: string | null
          eco_sync_at?: string | null
          eco_sync_count?: number | null
          eco_sync_error?: string | null
          eco_sync_error_at?: string | null
          eco_token?: string | null
          eco_token_exp?: string | null
          feishu_chat_id?: string | null
          feishu_chat_name?: string | null
          id?: number
          last_run_at?: string | null
          last_run_summary?: Json | null
          threshold_days?: number
          updated_at?: string
        }
        Relationships: []
      }
      co_adv_active: {
        Row: {
          advertiser_id: string
          d: string
        }
        ComputedFields: never
        Insert: {
          advertiser_id: string
          d: string
        }
        Update: {
          advertiser_id?: string
          d?: string
        }
        Relationships: []
      }
      co_avatar: {
        Row: {
          checked_at: string
          country: string
          expires_at: string | null
          open_id: string
          url: string | null
        }
        ComputedFields: never
        Insert: {
          checked_at?: string
          country: string
          expires_at?: string | null
          open_id: string
          url?: string | null
        }
        Update: {
          checked_at?: string
          country?: string
          expires_at?: string | null
          open_id?: string
          url?: string | null
        }
        Relationships: []
      }
      co_campaign: {
        Row: {
          advertiser_id: number
          campaign_id: number
          country: string | null
          name: string | null
          seen_at: string | null
          status: string | null
        }
        ComputedFields: never
        Insert: {
          advertiser_id: number
          campaign_id: number
          country?: string | null
          name?: string | null
          seen_at?: string | null
          status?: string | null
        }
        Update: {
          advertiser_id?: number
          campaign_id?: number
          country?: string | null
          name?: string | null
          seen_at?: string | null
          status?: string | null
        }
        Relationships: []
      }
      co_daily: {
        Row: {
          advertiser_id: number
          campaign_id: number | null
          clicks: number
          cost_c: number
          country: string
          gmv_c: number
          imps: number
          orders: number
          spu: number
          stat_date: string
          vid: number
        }
        ComputedFields: never
        Insert: {
          advertiser_id: number
          campaign_id?: number | null
          clicks?: number
          cost_c?: number
          country: string
          gmv_c?: number
          imps?: number
          orders?: number
          spu: number
          stat_date: string
          vid: number
        }
        Update: {
          advertiser_id?: number
          campaign_id?: number | null
          clicks?: number
          cost_c?: number
          country?: string
          gmv_c?: number
          imps?: number
          orders?: number
          spu?: number
          stat_date?: string
          vid?: number
        }
        Relationships: []
      }
      co_own_accounts: {
        Row: {
          code: string | null
          country: string
          handle: string | null
          hk: string | null
          nickname: string | null
          nk: string | null
          synced_at: string
        }
        ComputedFields: never
        Insert: {
          code?: string | null
          country: string
          handle?: string | null
          hk?: string | null
          nickname?: string | null
          nk?: string | null
          synced_at?: string
        }
        Update: {
          code?: string | null
          country?: string
          handle?: string | null
          hk?: string | null
          nickname?: string | null
          nk?: string | null
          synced_at?: string
        }
        Relationships: []
      }
      co_owner_cache: {
        Row: {
          computed_at: string
          handle: string | null
          month: string
          nick: string | null
          site: string
          staff: string | null
          vid: string
        }
        ComputedFields: never
        Insert: {
          computed_at?: string
          handle?: string | null
          month: string
          nick?: string | null
          site: string
          staff?: string | null
          vid: string
        }
        Update: {
          computed_at?: string
          handle?: string | null
          month?: string
          nick?: string | null
          site?: string
          staff?: string | null
          vid?: string
        }
        Relationships: []
      }
      co_payload_cache: {
        Row: {
          built_at: string
          d_end: string
          d_start: string
          payload: string
          site_key: string
        }
        ComputedFields: never
        Insert: {
          built_at?: string
          d_end: string
          d_start: string
          payload: string
          site_key?: string
        }
        Update: {
          built_at?: string
          d_end?: string
          d_start?: string
          payload?: string
          site_key?: string
        }
        Relationships: []
      }
      co_pid_img: {
        Row: {
          checked_at: string
          country: string
          error: string | null
          pid: string
          thumb: string | null
          url: string | null
        }
        ComputedFields: never
        Insert: {
          checked_at?: string
          country: string
          error?: string | null
          pid: string
          thumb?: string | null
          url?: string | null
        }
        Update: {
          checked_at?: string
          country?: string
          error?: string | null
          pid?: string
          thumb?: string | null
          url?: string | null
        }
        Relationships: []
      }
      co_query_cache: {
        Row: {
          built_at: string
          d_end: string
          d_start: string
          data: NonNullable<Json>
          site_key: string
        }
        ComputedFields: never
        Insert: {
          built_at?: string
          d_end: string
          d_start: string
          data: NonNullable<Json>
          site_key: string
        }
        Update: {
          built_at?: string
          d_end?: string
          d_start?: string
          data?: NonNullable<Json>
          site_key?: string
        }
        Relationships: []
      }
      co_settings: {
        Row: {
          bf_cursor: number | null
          bf_errors: number
          bf_from: string | null
          bf_to: string | null
          bf_total: number | null
          bf_tries: number
          bf_updated_at: string | null
          cycle_started_at: string | null
          id: number
          names_cursor: number | null
          own_kw: string
          step_lease_until: string | null
          sync_cursor: number | null
          sync_tries: number
          t_cr: number
          t_vid: number
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          bf_cursor?: number | null
          bf_errors?: number
          bf_from?: string | null
          bf_to?: string | null
          bf_total?: number | null
          bf_tries?: number
          bf_updated_at?: string | null
          cycle_started_at?: string | null
          id?: number
          names_cursor?: number | null
          own_kw?: string
          step_lease_until?: string | null
          sync_cursor?: number | null
          sync_tries?: number
          t_cr?: number
          t_vid?: number
          updated_at?: string | null
        }
        Update: {
          bf_cursor?: number | null
          bf_errors?: number
          bf_from?: string | null
          bf_to?: string | null
          bf_total?: number | null
          bf_tries?: number
          bf_updated_at?: string | null
          cycle_started_at?: string | null
          id?: number
          names_cursor?: number | null
          own_kw?: string
          step_lease_until?: string | null
          sync_cursor?: number | null
          sync_tries?: number
          t_cr?: number
          t_vid?: number
          updated_at?: string | null
        }
        Relationships: []
      }
      co_state: {
        Row: {
          advertiser_id: number
          advertiser_name: string | null
          country: string | null
          currency: string | null
          last_error: string | null
          last_ok_at: string | null
          last_rows: number | null
          last_run_at: string | null
        }
        ComputedFields: never
        Insert: {
          advertiser_id: number
          advertiser_name?: string | null
          country?: string | null
          currency?: string | null
          last_error?: string | null
          last_ok_at?: string | null
          last_rows?: number | null
          last_run_at?: string | null
        }
        Update: {
          advertiser_id?: number
          advertiser_name?: string | null
          country?: string | null
          currency?: string | null
          last_error?: string | null
          last_ok_at?: string | null
          last_rows?: number | null
          last_run_at?: string | null
        }
        Relationships: []
      }
      co_vid: {
        Row: {
          author_type: string | null
          checked_at: string | null
          country: string | null
          handle: string | null
          nickname: string | null
          open_id: string | null
          posted_local: string | null
          vid: number
        }
        ComputedFields: never
        Insert: {
          author_type?: string | null
          checked_at?: string | null
          country?: string | null
          handle?: string | null
          nickname?: string | null
          open_id?: string | null
          posted_local?: string | null
          vid: number
        }
        Update: {
          author_type?: string | null
          checked_at?: string | null
          country?: string | null
          handle?: string | null
          nickname?: string | null
          open_id?: string | null
          posted_local?: string | null
          vid?: number
        }
        Relationships: []
      }
      co_vid_status: {
        Row: {
          advertiser_id: number
          status: string
          updated_at: string
          vid: number
        }
        ComputedFields: never
        Insert: {
          advertiser_id: number
          status: string
          updated_at?: string
          vid: number
        }
        Update: {
          advertiser_id?: number
          status?: string
          updated_at?: string
          vid?: number
        }
        Relationships: []
      }
      connection_material_registry: {
        Row: {
          auth_code: string | null
          country: string
          created_at: string
          fan_count: number | null
          gmv_usd: number | null
          handle: string
          id: string
          post_date: string | null
          register_date: string | null
          row_number: number | null
          sample_date: string | null
          sku: string | null
          source_sheet: string
          source_type: string
          staff_active: boolean
          staff_name: string
          synced_at: string
          vid: string
        }
        ComputedFields: never
        Insert: {
          auth_code?: string | null
          country?: string
          created_at?: string
          fan_count?: number | null
          gmv_usd?: number | null
          handle?: string
          id?: string
          post_date?: string | null
          register_date?: string | null
          row_number?: number | null
          sample_date?: string | null
          sku?: string | null
          source_sheet: string
          source_type: string
          staff_active?: boolean
          staff_name: string
          synced_at?: string
          vid?: string
        }
        Update: {
          auth_code?: string | null
          country?: string
          created_at?: string
          fan_count?: number | null
          gmv_usd?: number | null
          handle?: string
          id?: string
          post_date?: string | null
          register_date?: string | null
          row_number?: number | null
          sample_date?: string | null
          sku?: string | null
          source_sheet?: string
          source_type?: string
          staff_active?: boolean
          staff_name?: string
          synced_at?: string
          vid?: string
        }
        Relationships: []
      }
      creator_360: {
        Row: {
          handle: string
          imported_at: string
          owner: string | null
          shop: string | null
          site: string
          tag: string | null
          updated_on: string | null
        }
        ComputedFields: never
        Insert: {
          handle: string
          imported_at?: string
          owner?: string | null
          shop?: string | null
          site: string
          tag?: string | null
          updated_on?: string | null
        }
        Update: {
          handle?: string
          imported_at?: string
          owner?: string | null
          shop?: string | null
          site?: string
          tag?: string | null
          updated_on?: string | null
        }
        Relationships: []
      }
      creator_alias: {
        Row: {
          alias_display: string | null
          alias_norm: string
          bd_name: string
          country: string
          created_at: string
          decided_by: string | null
          evidence: Json | null
          evidence_vids: number
          id: string
          source: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          alias_display?: string | null
          alias_norm: string
          bd_name: string
          country?: string
          created_at?: string
          decided_by?: string | null
          evidence?: Json | null
          evidence_vids?: number
          id?: string
          source: string
          updated_at?: string
        }
        Update: {
          alias_display?: string | null
          alias_norm?: string
          bd_name?: string
          country?: string
          created_at?: string
          decided_by?: string | null
          evidence?: Json | null
          evidence_vids?: number
          id?: string
          source?: string
          updated_at?: string
        }
        Relationships: []
      }
      creator_attribution_stages: {
        Row: {
          built_at: string
          country: string
          created_at: string
          creator_id: string | null
          creator_key: string
          end_date: string | null
          evidence: Json | null
          id: string
          staff_name: string
          stage_type: string
          start_date: string
          updated_at: string
          valid_range: unknown
        }
        ComputedFields: never
        Insert: {
          built_at?: string
          country: string
          created_at?: string
          creator_id?: string | null
          creator_key: string
          end_date?: string | null
          evidence?: Json | null
          id?: string
          staff_name: string
          stage_type: string
          start_date: string
          updated_at?: string
          valid_range?: never
        }
        Update: {
          built_at?: string
          country?: string
          created_at?: string
          creator_id?: string | null
          creator_key?: string
          end_date?: string | null
          evidence?: Json | null
          id?: string
          staff_name?: string
          stage_type?: string
          start_date?: string
          updated_at?: string
          valid_range?: never
        }
        Relationships: [
          {
            foreignKeyName: "creator_attribution_stages_creator_id_fkey"
            columns: ["creator_id"]
            isOneToOne: false
            referencedRelation: "creator_entities"
            referencedColumns: ["creator_id"]
          },
        ]
      }
      creator_entities: {
        Row: {
          created_at: string
          creator_id: string
          identity_signature: string
          merged_into: string | null
          site: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          creator_id?: string
          identity_signature: string
          merged_into?: string | null
          site: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          creator_id?: string
          identity_signature?: string
          merged_into?: string | null
          site?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "creator_entities_merged_into_fkey"
            columns: ["merged_into"]
            isOneToOne: false
            referencedRelation: "creator_entities"
            referencedColumns: ["creator_id"]
          },
        ]
      }
      creator_identity_aliases: {
        Row: {
          created_at: string
          creator_id: string
          first_seen_date: string | null
          id: string
          identity_type: string
          identity_value: string
          last_seen_date: string | null
          normalized_value: string
          site: string
          source: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          creator_id: string
          first_seen_date?: string | null
          id?: string
          identity_type: string
          identity_value?: string
          last_seen_date?: string | null
          normalized_value: string
          site: string
          source: string
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          creator_id?: string
          first_seen_date?: string | null
          id?: string
          identity_type?: string
          identity_value?: string
          last_seen_date?: string | null
          normalized_value?: string
          site?: string
          source?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "creator_identity_aliases_creator_id_fkey"
            columns: ["creator_id"]
            isOneToOne: false
            referencedRelation: "creator_entities"
            referencedColumns: ["creator_id"]
          },
        ]
      }
      creator_identity_edges: {
        Row: {
          created_at: string
          decided_by: string | null
          evidence: Json | null
          feishu_nickname_norm: string
          feishu_username_norm: string
          gmv_nickname_norm: string
          id: string
          last_observed_date: string | null
          observed_date: string | null
          site: string
          source: string
          status: string
          updated_at: string
          vid: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          decided_by?: string | null
          evidence?: Json | null
          feishu_nickname_norm?: string
          feishu_username_norm?: string
          gmv_nickname_norm?: string
          id?: string
          last_observed_date?: string | null
          observed_date?: string | null
          site: string
          source: string
          status?: string
          updated_at?: string
          vid: string
        }
        Update: {
          created_at?: string
          decided_by?: string | null
          evidence?: Json | null
          feishu_nickname_norm?: string
          feishu_username_norm?: string
          gmv_nickname_norm?: string
          id?: string
          last_observed_date?: string | null
          observed_date?: string | null
          site?: string
          source?: string
          status?: string
          updated_at?: string
          vid?: string
        }
        Relationships: []
      }
      creator_ownership: {
        Row: {
          country: string
          created_at: string
          display_name: string | null
          evidence: Json | null
          first_register_date: string | null
          follower_count: number | null
          id: string
          key_type: string
          match_key: string
          owner_bd: string
          owner_last_register_date: string | null
          resolved_at: string
          transfer_count: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          country?: string
          created_at?: string
          display_name?: string | null
          evidence?: Json | null
          first_register_date?: string | null
          follower_count?: number | null
          id?: string
          key_type: string
          match_key: string
          owner_bd: string
          owner_last_register_date?: string | null
          resolved_at?: string
          transfer_count?: number
          updated_at?: string
        }
        Update: {
          country?: string
          created_at?: string
          display_name?: string | null
          evidence?: Json | null
          first_register_date?: string | null
          follower_count?: number | null
          id?: string
          key_type?: string
          match_key?: string
          owner_bd?: string
          owner_last_register_date?: string | null
          resolved_at?: string
          transfer_count?: number
          updated_at?: string
        }
        Relationships: []
      }
      creator_ownership_next: {
        Row: {
          batch_id: string
          country: string
          created_at: string
          display_name: string | null
          evidence: Json | null
          first_register_date: string | null
          follower_count: number | null
          key_type: string
          match_key: string
          owner_bd: string
          owner_last_register_date: string | null
          resolved_at: string
          transfer_count: number
        }
        ComputedFields: never
        Insert: {
          batch_id: string
          country?: string
          created_at?: string
          display_name?: string | null
          evidence?: Json | null
          first_register_date?: string | null
          follower_count?: number | null
          key_type: string
          match_key: string
          owner_bd: string
          owner_last_register_date?: string | null
          resolved_at?: string
          transfer_count?: number
        }
        Update: {
          batch_id?: string
          country?: string
          created_at?: string
          display_name?: string | null
          evidence?: Json | null
          first_register_date?: string | null
          follower_count?: number | null
          key_type?: string
          match_key?: string
          owner_bd?: string
          owner_last_register_date?: string | null
          resolved_at?: string
          transfer_count?: number
        }
        Relationships: []
      }
      creator_registry: {
        Row: {
          country: string
          created_at: string
          follower_count: number | null
          handle_norm: string
          handle_raw: string
          id: string
          nickname_norm: string
          nickname_raw: string
          register_date: string | null
          registered_sku: string | null
          role: string
          row_number: number | null
          sample_date: string | null
          source: string
          source_sheet: string
          staff_active: boolean
          staff_name: string
          updated_at: string
          vid: string
        }
        ComputedFields: never
        Insert: {
          country?: string
          created_at?: string
          follower_count?: number | null
          handle_norm?: string
          handle_raw?: string
          id?: string
          nickname_norm?: string
          nickname_raw?: string
          register_date?: string | null
          registered_sku?: string | null
          role: string
          row_number?: number | null
          sample_date?: string | null
          source: string
          source_sheet: string
          staff_active?: boolean
          staff_name: string
          updated_at?: string
          vid?: string
        }
        Update: {
          country?: string
          created_at?: string
          follower_count?: number | null
          handle_norm?: string
          handle_raw?: string
          id?: string
          nickname_norm?: string
          nickname_raw?: string
          register_date?: string | null
          registered_sku?: string | null
          role?: string
          row_number?: number | null
          sample_date?: string | null
          source?: string
          source_sheet?: string
          staff_active?: boolean
          staff_name?: string
          updated_at?: string
          vid?: string
        }
        Relationships: []
      }
      creator_tags: {
        Row: {
          created_at: string
          created_by: string
          handle: string
          site: string
          tag: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by: string
          handle: string
          site: string
          tag: string
        }
        Update: {
          created_at?: string
          created_by?: string
          handle?: string
          site?: string
          tag?: string
        }
        Relationships: []
      }
      cron_req_log: {
        Row: {
          created_at: string
          id: number
          jobname: string
          request_id: number | null
          resp_at: string | null
          resp_content: string | null
          resp_error: string | null
          resp_status: number | null
          resp_timed_out: boolean | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: number
          jobname: string
          request_id?: number | null
          resp_at?: string | null
          resp_content?: string | null
          resp_error?: string | null
          resp_status?: number | null
          resp_timed_out?: boolean | null
        }
        Update: {
          created_at?: string
          id?: number
          jobname?: string
          request_id?: number | null
          resp_at?: string | null
          resp_content?: string | null
          resp_error?: string | null
          resp_status?: number | null
          resp_timed_out?: boolean | null
        }
        Relationships: []
      }
      eco_balances: {
        Row: {
          advertiser_id: string
          available: number | null
          consumption: number | null
          currency: string | null
          fetched_at: string
          frozen: number | null
          name: string | null
          total: number | null
        }
        ComputedFields: never
        Insert: {
          advertiser_id: string
          available?: number | null
          consumption?: number | null
          currency?: string | null
          fetched_at?: string
          frozen?: number | null
          name?: string | null
          total?: number | null
        }
        Update: {
          advertiser_id?: string
          available?: number | null
          consumption?: number | null
          currency?: string | null
          fetched_at?: string
          frozen?: number | null
          name?: string | null
          total?: number | null
        }
        Relationships: []
      }
      engrave_ask_settings: {
        Row: {
          ask_key: string
          id: number
          shop_ids: string[]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          ask_key?: string
          id?: number
          shop_ids?: string[]
          updated_at?: string
        }
        Update: {
          ask_key?: string
          id?: number
          shop_ids?: string[]
          updated_at?: string
        }
        Relationships: []
      }
      engrave_followup_settings: {
        Row: {
          enabled: boolean
          feishu_sheet_id: string | null
          feishu_spreadsheet: string | null
          id: number
          last_ok_at: string | null
          last_report: Json | null
          last_run_at: string | null
          lookback_days: number
          min_engraved: number
          min_items: number
          running_until: string | null
          shop_ids: string[]
          single_no_msg: boolean
        }
        ComputedFields: never
        Insert: {
          enabled?: boolean
          feishu_sheet_id?: string | null
          feishu_spreadsheet?: string | null
          id?: number
          last_ok_at?: string | null
          last_report?: Json | null
          last_run_at?: string | null
          lookback_days?: number
          min_engraved?: number
          min_items?: number
          running_until?: string | null
          shop_ids?: string[]
          single_no_msg?: boolean
        }
        Update: {
          enabled?: boolean
          feishu_sheet_id?: string | null
          feishu_spreadsheet?: string | null
          id?: number
          last_ok_at?: string | null
          last_report?: Json | null
          last_run_at?: string | null
          lookback_days?: number
          min_engraved?: number
          min_items?: number
          running_until?: string | null
          shop_ids?: string[]
          single_no_msg?: boolean
        }
        Relationships: []
      }
      engrave_followups: {
        Row: {
          check_count: number
          close_reason: string | null
          closed_at: string | null
          create_time: string | null
          cs_changed_at: string | null
          cs_status: string | null
          engrave_qty: number
          engrave_skus: string
          first_flagged_at: string
          item_qty: number
          last_checked_at: string
          order_id: string
          order_status: string | null
          region: string | null
          shop_id: string
          shop_name: string | null
          status: string
        }
        ComputedFields: never
        Insert: {
          check_count?: number
          close_reason?: string | null
          closed_at?: string | null
          create_time?: string | null
          cs_changed_at?: string | null
          cs_status?: string | null
          engrave_qty?: number
          engrave_skus?: string
          first_flagged_at?: string
          item_qty?: number
          last_checked_at?: string
          order_id: string
          order_status?: string | null
          region?: string | null
          shop_id: string
          shop_name?: string | null
          status?: string
        }
        Update: {
          check_count?: number
          close_reason?: string | null
          closed_at?: string | null
          create_time?: string | null
          cs_changed_at?: string | null
          cs_status?: string | null
          engrave_qty?: number
          engrave_skus?: string
          first_flagged_at?: string
          item_qty?: number
          last_checked_at?: string
          order_id?: string
          order_status?: string | null
          region?: string | null
          shop_id?: string
          shop_name?: string | null
          status?: string
        }
        Relationships: []
      }
      feishu_sheet_config: {
        Row: {
          access: string
          column_map: NonNullable<Json>
          config_key: string
          created_at: string
          enabled: boolean
          id: string
          note: string
          read_range: string
          sheet_name: string
          sort_order: number
          spreadsheet_env: string
          spreadsheet_label: string
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          access?: string
          column_map?: NonNullable<Json>
          config_key: string
          created_at?: string
          enabled?: boolean
          id?: string
          note?: string
          read_range?: string
          sheet_name: string
          sort_order?: number
          spreadsheet_env?: string
          spreadsheet_label: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          access?: string
          column_map?: NonNullable<Json>
          config_key?: string
          created_at?: string
          enabled?: boolean
          id?: string
          note?: string
          read_range?: string
          sheet_name?: string
          sort_order?: number
          spreadsheet_env?: string
          spreadsheet_label?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      fin_day_facts: {
        Row: {
          d: string
          doc: NonNullable<Json>
          refreshed_at: string
          site: string
        }
        ComputedFields: never
        Insert: {
          d: string
          doc: NonNullable<Json>
          refreshed_at?: string
          site: string
        }
        Update: {
          d?: string
          doc?: NonNullable<Json>
          refreshed_at?: string
          site?: string
        }
        Relationships: []
      }
      fin_feishu_snapshot: {
        Row: {
          id: number
          synced_at: string
          tables: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          id?: number
          synced_at?: string
          tables: NonNullable<Json>
        }
        Update: {
          id?: number
          synced_at?: string
          tables?: NonNullable<Json>
        }
        Relationships: []
      }
      fin_hist_facts: {
        Row: {
          check_doc: Json | null
          doc: Json | null
          error: string | null
          locked_at: string | null
          old_gmv: number | null
          refreshed_at: string | null
          site: string
          tries: number
          verdict: string | null
          ym: string
        }
        ComputedFields: never
        Insert: {
          check_doc?: Json | null
          doc?: Json | null
          error?: string | null
          locked_at?: string | null
          old_gmv?: number | null
          refreshed_at?: string | null
          site: string
          tries?: number
          verdict?: string | null
          ym: string
        }
        Update: {
          check_doc?: Json | null
          doc?: Json | null
          error?: string | null
          locked_at?: string | null
          old_gmv?: number | null
          refreshed_at?: string | null
          site?: string
          tries?: number
          verdict?: string | null
          ym?: string
        }
        Relationships: []
      }
      fin_hist_jobs: {
        Row: {
          done_at: string | null
          fired_at: string | null
          part: string
          site: string
          tries: number
          ym: string
        }
        ComputedFields: never
        Insert: {
          done_at?: string | null
          fired_at?: string | null
          part: string
          site: string
          tries?: number
          ym: string
        }
        Update: {
          done_at?: string | null
          fired_at?: string | null
          part?: string
          site?: string
          tries?: number
          ym?: string
        }
        Relationships: []
      }
      fin_month_facts: {
        Row: {
          doc: NonNullable<Json>
          locked_at: string | null
          refreshed_at: string
          site: string
          ym: string
        }
        ComputedFields: never
        Insert: {
          doc: NonNullable<Json>
          locked_at?: string | null
          refreshed_at?: string
          site: string
          ym: string
        }
        Update: {
          doc?: NonNullable<Json>
          locked_at?: string | null
          refreshed_at?: string
          site?: string
          ym?: string
        }
        Relationships: []
      }
      fin_settings: {
        Row: {
          id: number
          last_writeback: Json | null
          summary_sheet: string
          tk_sheet: string
          writeback_enabled: boolean
        }
        ComputedFields: never
        Insert: {
          id: number
          last_writeback?: Json | null
          summary_sheet?: string
          tk_sheet?: string
          writeback_enabled?: boolean
        }
        Update: {
          id?: number
          last_writeback?: Json | null
          summary_sheet?: string
          tk_sheet?: string
          writeback_enabled?: boolean
        }
        Relationships: []
      }
      fin_shops: {
        Row: {
          enabled: boolean
          shop_id: string
          site: string
          tz: string
        }
        ComputedFields: never
        Insert: {
          enabled?: boolean
          shop_id: string
          site: string
          tz: string
        }
        Update: {
          enabled?: boolean
          shop_id?: string
          site?: string
          tz?: string
        }
        Relationships: []
      }
      fm_creators: {
        Row: {
          d: NonNullable<Json>
          handle: string
          imported_at: string
          nickname: string
          region: string
        }
        ComputedFields: never
        Insert: {
          d?: NonNullable<Json>
          handle: string
          imported_at?: string
          nickname?: string
          region: string
        }
        Update: {
          d?: NonNullable<Json>
          handle?: string
          imported_at?: string
          nickname?: string
          region?: string
        }
        Relationships: []
      }
      fm_regions: {
        Row: {
          cols: NonNullable<Json>
          file_name: string | null
          imported_at: string | null
          imported_by: string | null
          region: string
          rows: number | null
        }
        ComputedFields: never
        Insert: {
          cols?: NonNullable<Json>
          file_name?: string | null
          imported_at?: string | null
          imported_by?: string | null
          region: string
          rows?: number | null
        }
        Update: {
          cols?: NonNullable<Json>
          file_name?: string | null
          imported_at?: string | null
          imported_by?: string | null
          region?: string
          rows?: number | null
        }
        Relationships: []
      }
      gmm_adv: {
        Row: {
          advertiser_id: number
          checked_at: string | null
          country: string | null
          timezone: string | null
        }
        ComputedFields: never
        Insert: {
          advertiser_id: number
          checked_at?: string | null
          country?: string | null
          timezone?: string | null
        }
        Update: {
          advertiser_id?: number
          checked_at?: string | null
          country?: string | null
          timezone?: string | null
        }
        Relationships: []
      }
      gmm_campaign: {
        Row: {
          advertiser_id: number
          campaign_id: number
          country: string | null
          info_at: string | null
          info_error: string | null
          name: string | null
          roas_bid: number | null
          seen_at: string | null
          specific_type: string | null
          spus: number[] | null
          status: string | null
        }
        ComputedFields: never
        Insert: {
          advertiser_id: number
          campaign_id: number
          country?: string | null
          info_at?: string | null
          info_error?: string | null
          name?: string | null
          roas_bid?: number | null
          seen_at?: string | null
          specific_type?: string | null
          spus?: number[] | null
          status?: string | null
        }
        Update: {
          advertiser_id?: number
          campaign_id?: number
          country?: string | null
          info_at?: string | null
          info_error?: string | null
          name?: string | null
          roas_bid?: number | null
          seen_at?: string | null
          specific_type?: string | null
          spus?: number[] | null
          status?: string | null
        }
        Relationships: []
      }
      gmm_intraday: {
        Row: {
          advertiser_id: number
          campaign_id: number
          cost_c: number
          gmv_c: number
          local_day: string
          orders: number
          snap_at: string
          spu: number
          vid: number
        }
        ComputedFields: never
        Insert: {
          advertiser_id: number
          campaign_id: number
          cost_c?: number
          gmv_c?: number
          local_day: string
          orders?: number
          snap_at: string
          spu: number
          vid: number
        }
        Update: {
          advertiser_id?: number
          campaign_id?: number
          cost_c?: number
          gmv_c?: number
          local_day?: string
          orders?: number
          snap_at?: string
          spu?: number
          vid?: number
        }
        Relationships: []
      }
      gmm_product: {
        Row: {
          checked_at: string | null
          country: string | null
          error: string | null
          first_sku: string | null
          product_id: number
          title: string | null
        }
        ComputedFields: never
        Insert: {
          checked_at?: string | null
          country?: string | null
          error?: string | null
          first_sku?: string | null
          product_id: number
          title?: string | null
        }
        Update: {
          checked_at?: string | null
          country?: string | null
          error?: string | null
          first_sku?: string | null
          product_id?: number
          title?: string | null
        }
        Relationships: []
      }
      gmm_settings: {
        Row: {
          countries: string[]
          id: number
          params: NonNullable<Json>
          run_cursor: number | null
          run_slot: string | null
          run_tries: number
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          countries?: string[]
          id?: number
          params?: NonNullable<Json>
          run_cursor?: number | null
          run_slot?: string | null
          run_tries?: number
          updated_at?: string | null
        }
        Update: {
          countries?: string[]
          id?: number
          params?: NonNullable<Json>
          run_cursor?: number | null
          run_slot?: string | null
          run_tries?: number
          updated_at?: string | null
        }
        Relationships: []
      }
      gmm_snap: {
        Row: {
          advertiser_id: number
          error: string | null
          local_day: string | null
          local_time: string | null
          rows: number | null
          snap_at: string
        }
        ComputedFields: never
        Insert: {
          advertiser_id: number
          error?: string | null
          local_day?: string | null
          local_time?: string | null
          rows?: number | null
          snap_at: string
        }
        Update: {
          advertiser_id?: number
          error?: string | null
          local_day?: string | null
          local_time?: string | null
          rows?: number | null
          snap_at?: string
        }
        Relationships: []
      }
      gmv_api_daily: {
        Row: {
          batch_id: string | null
          country: string
          detail: NonNullable<Json>
          error: string | null
          month: string
          phase: string
          run_date: string
          tries: number
          updated_at: string
          upload_id: string | null
        }
        ComputedFields: never
        Insert: {
          batch_id?: string | null
          country: string
          detail?: NonNullable<Json>
          error?: string | null
          month: string
          phase?: string
          run_date: string
          tries?: number
          updated_at?: string
          upload_id?: string | null
        }
        Update: {
          batch_id?: string | null
          country?: string
          detail?: NonNullable<Json>
          error?: string | null
          month?: string
          phase?: string
          run_date?: string
          tries?: number
          updated_at?: string
          upload_id?: string | null
        }
        Relationships: []
      }
      gmv_api_daily_state: {
        Row: {
          auth_missing: string[]
          id: number
          lease_until: string | null
          notified_date: string | null
        }
        ComputedFields: never
        Insert: {
          auth_missing?: string[]
          id?: number
          lease_until?: string | null
          notified_date?: string | null
        }
        Update: {
          auth_missing?: string[]
          id?: number
          lease_until?: string | null
          notified_date?: string | null
        }
        Relationships: []
      }
      gmv_exchange_rates: {
        Row: {
          currency: string
          enabled: boolean
          updated_at: string
          updated_by: string | null
          usd_rate: number
        }
        ComputedFields: never
        Insert: {
          currency: string
          enabled?: boolean
          updated_at?: string
          updated_by?: string | null
          usd_rate: number
        }
        Update: {
          currency?: string
          enabled?: boolean
          updated_at?: string
          updated_by?: string | null
          usd_rate?: number
        }
        Relationships: []
      }
      gmv_max_adv_daily: {
        Row: {
          advertiser_id: string
          cost: number
          country: string
          fetched_at: string
          gross_revenue: number
          orders: number
          stat_date: string
        }
        ComputedFields: never
        Insert: {
          advertiser_id: string
          cost?: number
          country: string
          fetched_at?: string
          gross_revenue?: number
          orders?: number
          stat_date: string
        }
        Update: {
          advertiser_id?: string
          cost?: number
          country?: string
          fetched_at?: string
          gross_revenue?: number
          orders?: number
          stat_date?: string
        }
        Relationships: []
      }
      gmv_max_import_logs: {
        Row: {
          advertiser_id: string
          advertiser_name: string
          batch_id: string
          bc_id: string
          bc_name: string
          campaign_name: string
          created_at: string
          group_note: string
          group_status: string
          id: number
          item_group_id: string
          kind: string
          new_campaign_id: string | null
          operator: string
          reason: string
          source: string
          source_advertiser_id: string
          source_advertiser_name: string
          source_bc_id: string
          source_bc_name: string
          source_campaign_id: string
          status: string
        }
        ComputedFields: never
        Insert: {
          advertiser_id?: string
          advertiser_name?: string
          batch_id: string
          bc_id?: string
          bc_name?: string
          campaign_name?: string
          created_at?: string
          group_note?: string
          group_status?: string
          id?: number
          item_group_id?: string
          kind?: string
          new_campaign_id?: string | null
          operator?: string
          reason?: string
          source?: string
          source_advertiser_id?: string
          source_advertiser_name?: string
          source_bc_id?: string
          source_bc_name?: string
          source_campaign_id?: string
          status?: string
        }
        Update: {
          advertiser_id?: string
          advertiser_name?: string
          batch_id?: string
          bc_id?: string
          bc_name?: string
          campaign_name?: string
          created_at?: string
          group_note?: string
          group_status?: string
          id?: number
          item_group_id?: string
          kind?: string
          new_campaign_id?: string | null
          operator?: string
          reason?: string
          source?: string
          source_advertiser_id?: string
          source_advertiser_name?: string
          source_bc_id?: string
          source_bc_name?: string
          source_campaign_id?: string
          status?: string
        }
        Relationships: []
      }
      gmv_max_material_agg: {
        Row: {
          account_name: string | null
          advertiser_id: string
          batch_id: string
          campaign_id: string
          clicks: number | null
          content_type_raw: string | null
          cost: number
          creative_type: string
          currency: string | null
          gross_revenue: number
          id: number
          impressions: number | null
          item_id: string
          orders: number
          posted_raw: string | null
          product_id: string
          title: string | null
        }
        ComputedFields: never
        Insert: {
          account_name?: string | null
          advertiser_id: string
          batch_id: string
          campaign_id: string
          clicks?: number | null
          content_type_raw?: string | null
          cost?: number
          creative_type: string
          currency?: string | null
          gross_revenue?: number
          id?: never
          impressions?: number | null
          item_id: string
          orders?: number
          posted_raw?: string | null
          product_id: string
          title?: string | null
        }
        Update: {
          account_name?: string | null
          advertiser_id?: string
          batch_id?: string
          campaign_id?: string
          clicks?: number | null
          content_type_raw?: string | null
          cost?: number
          creative_type?: string
          currency?: string | null
          gross_revenue?: number
          id?: never
          impressions?: number | null
          item_id?: string
          orders?: number
          posted_raw?: string | null
          product_id?: string
          title?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "gmv_max_material_agg_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "gmv_max_material_batches"
            referencedColumns: ["id"]
          },
        ]
      }
      gmv_max_material_batches: {
        Row: {
          advertisers: NonNullable<Json>
          country: string
          error: string | null
          fields: NonNullable<Json>
          finished_at: string | null
          id: string
          month: string
          reconciled_at: string | null
          report: Json | null
          started_at: string
          status: string
          triggered_by: string | null
        }
        ComputedFields: never
        Insert: {
          advertisers?: NonNullable<Json>
          country: string
          error?: string | null
          fields?: NonNullable<Json>
          finished_at?: string | null
          id?: string
          month: string
          reconciled_at?: string | null
          report?: Json | null
          started_at?: string
          status?: string
          triggered_by?: string | null
        }
        Update: {
          advertisers?: NonNullable<Json>
          country?: string
          error?: string | null
          fields?: NonNullable<Json>
          finished_at?: string | null
          id?: string
          month?: string
          reconciled_at?: string | null
          report?: Json | null
          started_at?: string
          status?: string
          triggered_by?: string | null
        }
        Relationships: []
      }
      gmv_max_sync_state: {
        Row: {
          id: string
          last_synced_at: string
          note: string | null
        }
        ComputedFields: never
        Insert: {
          id: string
          last_synced_at?: string
          note?: string | null
        }
        Update: {
          id?: string
          last_synced_at?: string
          note?: string | null
        }
        Relationships: []
      }
      gmv_max_vid_daily: {
        Row: {
          ad_video_view_rate_2s: number | null
          ad_video_view_rate_6s: number | null
          ad_video_view_rate_p100: number | null
          ad_video_view_rate_p25: number | null
          ad_video_view_rate_p50: number | null
          ad_video_view_rate_p75: number | null
          advertiser_id: string
          campaign_id: string
          campaign_name: string | null
          campaign_operation_status: string | null
          cost: number
          country: string
          created_at: string
          creative_delivery_status: string | null
          currency: string | null
          gross_revenue: number
          id: string
          item_group_id: string
          orders: number
          product_clicks: number
          product_impressions: number
          shop_content_type: string | null
          stat_date: string
          tt_account_authorization_type: string | null
          tt_account_name: string | null
          vid: string
        }
        ComputedFields: never
        Insert: {
          ad_video_view_rate_2s?: number | null
          ad_video_view_rate_6s?: number | null
          ad_video_view_rate_p100?: number | null
          ad_video_view_rate_p25?: number | null
          ad_video_view_rate_p50?: number | null
          ad_video_view_rate_p75?: number | null
          advertiser_id: string
          campaign_id?: string
          campaign_name?: string | null
          campaign_operation_status?: string | null
          cost?: number
          country?: string
          created_at?: string
          creative_delivery_status?: string | null
          currency?: string | null
          gross_revenue?: number
          id?: string
          item_group_id?: string
          orders?: number
          product_clicks?: number
          product_impressions?: number
          shop_content_type?: string | null
          stat_date: string
          tt_account_authorization_type?: string | null
          tt_account_name?: string | null
          vid?: string
        }
        Update: {
          ad_video_view_rate_2s?: number | null
          ad_video_view_rate_6s?: number | null
          ad_video_view_rate_p100?: number | null
          ad_video_view_rate_p25?: number | null
          ad_video_view_rate_p50?: number | null
          ad_video_view_rate_p75?: number | null
          advertiser_id?: string
          campaign_id?: string
          campaign_name?: string | null
          campaign_operation_status?: string | null
          cost?: number
          country?: string
          created_at?: string
          creative_delivery_status?: string | null
          currency?: string | null
          gross_revenue?: number
          id?: string
          item_group_id?: string
          orders?: number
          product_clicks?: number
          product_impressions?: number
          shop_content_type?: string | null
          stat_date?: string
          tt_account_authorization_type?: string | null
          tt_account_name?: string | null
          vid?: string
        }
        Relationships: []
      }
      gmv_max_vid_meta: {
        Row: {
          advertiser_id: string | null
          campaign_id: string | null
          created_at: string
          item_group_id: string | null
          posted_at: string | null
          shop_content_type: string | null
          title: string | null
          tt_account_authorization_type: string | null
          tt_account_name: string | null
          vid: string
        }
        ComputedFields: never
        Insert: {
          advertiser_id?: string | null
          campaign_id?: string | null
          created_at?: string
          item_group_id?: string | null
          posted_at?: string | null
          shop_content_type?: string | null
          title?: string | null
          tt_account_authorization_type?: string | null
          tt_account_name?: string | null
          vid: string
        }
        Update: {
          advertiser_id?: string | null
          campaign_id?: string | null
          created_at?: string
          item_group_id?: string | null
          posted_at?: string | null
          shop_content_type?: string | null
          title?: string | null
          tt_account_authorization_type?: string | null
          tt_account_name?: string | null
          vid?: string
        }
        Relationships: []
      }
      gmv_targets: {
        Row: {
          created_at: string
          id: string
          material_target: number
          month: string
          note: string | null
          role: string
          sites: string[]
          staff_name: string
          target_group_id: string
          target_usd: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          material_target?: number
          month: string
          note?: string | null
          role?: string
          sites?: string[]
          staff_name: string
          target_group_id: string
          target_usd?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          material_target?: number
          month?: string
          note?: string | null
          role?: string
          sites?: string[]
          staff_name?: string
          target_group_id?: string
          target_usd?: number
          updated_at?: string
        }
        Relationships: []
      }
      im_convs: {
        Row: {
          conv_id: number
          creator_im_id: string | null
          handle: string
          last_at: string | null
          last_in_at: string | null
          last_out_at: string | null
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          conv_id: number
          creator_im_id?: string | null
          handle?: string
          last_at?: string | null
          last_in_at?: string | null
          last_out_at?: string | null
          shop_id: string
        }
        Update: {
          conv_id?: number
          creator_im_id?: string | null
          handle?: string
          last_at?: string | null
          last_in_at?: string | null
          last_out_at?: string | null
          shop_id?: string
        }
        Relationships: []
      }
      im_messages: {
        Row: {
          at: string
          bd: string | null
          conv_id: number
          id: number
          ref: string | null
          src: string | null
          text_id: number | null
          type: string
          who: string
        }
        ComputedFields: never
        Insert: {
          at: string
          bd?: string | null
          conv_id: number
          id: number
          ref?: string | null
          src?: string | null
          text_id?: number | null
          type: string
          who: string
        }
        Update: {
          at?: string
          bd?: string | null
          conv_id?: number
          id?: number
          ref?: string | null
          src?: string | null
          text_id?: number | null
          type?: string
          who?: string
        }
        Relationships: []
      }
      im_texts: {
        Row: {
          content: string
          id: number
        }
        ComputedFields: never
        Insert: {
          content: string
          id: number
        }
        Update: {
          content?: string
          id?: number
        }
        Relationships: []
      }
      key_creator_reminders: {
        Row: {
          handle: string
          owner_bd: string | null
          sent_at: string
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          handle: string
          owner_bd?: string | null
          sent_at?: string
          shop_id: string
        }
        Update: {
          handle?: string
          owner_bd?: string | null
          sent_at?: string
          shop_id?: string
        }
        Relationships: []
      }
      outreach_conflicts: {
        Row: {
          bds: string[]
          created_at: string
          creator_key: string
          decided_at: string | null
          decided_by: string | null
          decision: string | null
          detail: string | null
          found_date: string
          id: string
          site_pool: string
          status: string
          type: string
          username: string | null
        }
        ComputedFields: never
        Insert: {
          bds: string[]
          created_at?: string
          creator_key: string
          decided_at?: string | null
          decided_by?: string | null
          decision?: string | null
          detail?: string | null
          found_date: string
          id?: string
          site_pool: string
          status?: string
          type: string
          username?: string | null
        }
        Update: {
          bds?: string[]
          created_at?: string
          creator_key?: string
          decided_at?: string | null
          decided_by?: string | null
          decision?: string | null
          detail?: string | null
          found_date?: string
          id?: string
          site_pool?: string
          status?: string
          type?: string
          username?: string | null
        }
        Relationships: []
      }
      outreach_creator_events: {
        Row: {
          bd: string | null
          created_at: string
          creator_key: string
          creator_open_id: string | null
          event: string
          event_at: string
          event_date: string
          id: string
          raw: Json | null
          ref: string
          shop_id: string | null
          site_pool: string
          source: string
          username: string | null
        }
        ComputedFields: never
        Insert: {
          bd?: string | null
          created_at?: string
          creator_key: string
          creator_open_id?: string | null
          event: string
          event_at: string
          event_date: string
          id?: string
          raw?: Json | null
          ref: string
          shop_id?: string | null
          site_pool: string
          source: string
          username?: string | null
        }
        Update: {
          bd?: string | null
          created_at?: string
          creator_key?: string
          creator_open_id?: string | null
          event?: string
          event_at?: string
          event_date?: string
          id?: string
          raw?: Json | null
          ref?: string
          shop_id?: string | null
          site_pool?: string
          source?: string
          username?: string | null
        }
        Relationships: []
      }
      outreach_creator_state: {
        Row: {
          anchor_date: string | null
          anchor_type: string | null
          computed_for: string
          cooldown_until: string | null
          creator_key: string
          creator_open_id: string | null
          last_touch_bd: string | null
          last_touch_date: string | null
          nickname: string | null
          owner_bd: string | null
          protect_until: string | null
          site_pool: string
          tag: string
          updated_at: string
          username: string | null
        }
        ComputedFields: never
        Insert: {
          anchor_date?: string | null
          anchor_type?: string | null
          computed_for: string
          cooldown_until?: string | null
          creator_key: string
          creator_open_id?: string | null
          last_touch_bd?: string | null
          last_touch_date?: string | null
          nickname?: string | null
          owner_bd?: string | null
          protect_until?: string | null
          site_pool: string
          tag?: string
          updated_at?: string
          username?: string | null
        }
        Update: {
          anchor_date?: string | null
          anchor_type?: string | null
          computed_for?: string
          cooldown_until?: string | null
          creator_key?: string
          creator_open_id?: string | null
          last_touch_bd?: string | null
          last_touch_date?: string | null
          nickname?: string | null
          owner_bd?: string | null
          protect_until?: string | null
          site_pool?: string
          tag?: string
          updated_at?: string
          username?: string | null
        }
        Relationships: []
      }
      outreach_hub_shops: {
        Row: {
          day: string | null
          done: NonNullable<Json>
          errors: NonNullable<Json>
          fails: NonNullable<Json>
          last_step_at: string | null
          lock_until: string | null
          ok_at: NonNullable<Json>
          shop_id: string
          state: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          day?: string | null
          done?: NonNullable<Json>
          errors?: NonNullable<Json>
          fails?: NonNullable<Json>
          last_step_at?: string | null
          lock_until?: string | null
          ok_at?: NonNullable<Json>
          shop_id: string
          state?: NonNullable<Json>
        }
        Update: {
          day?: string | null
          done?: NonNullable<Json>
          errors?: NonNullable<Json>
          fails?: NonNullable<Json>
          last_step_at?: string | null
          lock_until?: string | null
          ok_at?: NonNullable<Json>
          shop_id?: string
          state?: NonNullable<Json>
        }
        Relationships: []
      }
      outreach_package_items: {
        Row: {
          at: string | null
          handle: string
          locked: boolean
          nickname: string
          package_id: string
          reason: string | null
          result: string | null
          seq: number
          site: string
        }
        ComputedFields: never
        Insert: {
          at?: string | null
          handle: string
          locked?: boolean
          nickname?: string
          package_id: string
          reason?: string | null
          result?: string | null
          seq: number
          site: string
        }
        Update: {
          at?: string | null
          handle?: string
          locked?: boolean
          nickname?: string
          package_id?: string
          reason?: string | null
          result?: string | null
          seq?: number
          site?: string
        }
        Relationships: [
          {
            foreignKeyName: "outreach_package_items_package_id_fkey"
            columns: ["package_id"]
            isOneToOne: false
            referencedRelation: "outreach_packages"
            referencedColumns: ["id"]
          },
        ]
      }
      outreach_packages: {
        Row: {
          bd: string
          claimed_at: string | null
          closed_at: string | null
          created_at: string
          created_by: string
          expires_at: string
          filters: Json | null
          id: string
          last_at: string | null
          message: string
          name: string
          shop_id: string
          site: string
          state: string
          total: number
        }
        ComputedFields: never
        Insert: {
          bd: string
          claimed_at?: string | null
          closed_at?: string | null
          created_at?: string
          created_by: string
          expires_at: string
          filters?: Json | null
          id?: string
          last_at?: string | null
          message: string
          name: string
          shop_id: string
          site: string
          state?: string
          total?: number
        }
        Update: {
          bd?: string
          claimed_at?: string | null
          closed_at?: string | null
          created_at?: string
          created_by?: string
          expires_at?: string
          filters?: Json | null
          id?: string
          last_at?: string | null
          message?: string
          name?: string
          shop_id?: string
          site?: string
          state?: string
          total?: number
        }
        Relationships: []
      }
      outreach_settings: {
        Row: {
          key: string
          note: string | null
          updated_at: string
          updated_by: string | null
          value: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          key: string
          note?: string | null
          updated_at?: string
          updated_by?: string | null
          value: NonNullable<Json>
        }
        Update: {
          key?: string
          note?: string | null
          updated_at?: string
          updated_by?: string | null
          value?: NonNullable<Json>
        }
        Relationships: []
      }
      outreach_touches: {
        Row: {
          batch_id: string | null
          bd: string
          channel: string
          client_ref: string | null
          content: string | null
          conversation_id: string | null
          created_at: string
          creator_key: string
          creator_open_id: string | null
          id: string
          kind: string
          label: string | null
          message_id: string | null
          message_type: string | null
          nickname: string | null
          reason: string | null
          result: string
          shop_id: string | null
          site_pool: string
          source: string
          tc_id: string | null
          touch_date: string
          touched_at: string
          username: string | null
        }
        ComputedFields: never
        Insert: {
          batch_id?: string | null
          bd: string
          channel: string
          client_ref?: string | null
          content?: string | null
          conversation_id?: string | null
          created_at?: string
          creator_key: string
          creator_open_id?: string | null
          id?: string
          kind: string
          label?: string | null
          message_id?: string | null
          message_type?: string | null
          nickname?: string | null
          reason?: string | null
          result?: string
          shop_id?: string | null
          site_pool: string
          source?: string
          tc_id?: string | null
          touch_date: string
          touched_at: string
          username?: string | null
        }
        Update: {
          batch_id?: string | null
          bd?: string
          channel?: string
          client_ref?: string | null
          content?: string | null
          conversation_id?: string | null
          created_at?: string
          creator_key?: string
          creator_open_id?: string | null
          id?: string
          kind?: string
          label?: string | null
          message_id?: string | null
          message_type?: string | null
          nickname?: string | null
          reason?: string | null
          result?: string
          shop_id?: string | null
          site_pool?: string
          source?: string
          tc_id?: string | null
          touch_date?: string
          touched_at?: string
          username?: string | null
        }
        Relationships: []
      }
      prod_day: {
        Row: {
          a: number
          ad: number
          b: number
          d: string
          fg: number
          fr: number
          g: number
          n: number
          name: string
          ns: number
          pid: string
          r: number
          s: number
          seller: string
          site: string
          sku_id: string
          sn: number
          sns: number
          ss: number
          ux: number
          w: Json | null
        }
        ComputedFields: never
        Insert: {
          a?: number
          ad?: number
          b?: number
          d: string
          fg?: number
          fr?: number
          g?: number
          n?: number
          name?: string
          ns?: number
          pid?: string
          r?: number
          s?: number
          seller?: string
          site: string
          sku_id?: string
          sn?: number
          sns?: number
          ss?: number
          ux?: number
          w?: Json | null
        }
        Update: {
          a?: number
          ad?: number
          b?: number
          d?: string
          fg?: number
          fr?: number
          g?: number
          n?: number
          name?: string
          ns?: number
          pid?: string
          r?: number
          s?: number
          seller?: string
          site?: string
          sku_id?: string
          sn?: number
          sns?: number
          ss?: number
          ux?: number
          w?: Json | null
        }
        Relationships: []
      }
      review_crawl_runs: {
        Row: {
          d: string
          msg: string | null
          ok: boolean
          products: number | null
          range_from: string | null
          range_to: string | null
          rows_in_range: number | null
          rows_total: number | null
          runs: number
          shop_key: string
          texts: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          d: string
          msg?: string | null
          ok: boolean
          products?: number | null
          range_from?: string | null
          range_to?: string | null
          rows_in_range?: number | null
          rows_total?: number | null
          runs?: number
          shop_key: string
          texts?: number | null
          updated_at?: string
        }
        Update: {
          d?: string
          msg?: string | null
          ok?: boolean
          products?: number | null
          range_from?: string | null
          range_to?: string | null
          rows_in_range?: number | null
          rows_total?: number | null
          runs?: number
          shop_key?: string
          texts?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      review_daily: {
        Row: {
          d: string
          orders: number | null
          product_id: string
          s1: number
          s2: number
          s3: number
          s4: number
          s5: number
          shop_key: string
          source: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          d: string
          orders?: number | null
          product_id: string
          s1?: number
          s2?: number
          s3?: number
          s4?: number
          s5?: number
          shop_key: string
          source: string
          updated_at?: string
        }
        Update: {
          d?: string
          orders?: number | null
          product_id?: string
          s1?: number
          s2?: number
          s3?: number
          s4?: number
          s5?: number
          shop_key?: string
          source?: string
          updated_at?: string
        }
        Relationships: []
      }
      review_jm: {
        Row: {
          at: string | null
          body_en: string | null
          body_lo: string | null
          code: string | null
          file: string | null
          has_img: boolean
          imgs: string[] | null
          lang: string | null
          name: string | null
          reason: string | null
          reply_en: string | null
          reply_lo: string | null
          review_id: string
          src: string
          star: number
          status: string | null
          title_en: string | null
          title_lo: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          at?: string | null
          body_en?: string | null
          body_lo?: string | null
          code?: string | null
          file?: string | null
          has_img?: boolean
          imgs?: string[] | null
          lang?: string | null
          name?: string | null
          reason?: string | null
          reply_en?: string | null
          reply_lo?: string | null
          review_id: string
          src: string
          star: number
          status?: string | null
          title_en?: string | null
          title_lo?: string | null
          updated_at?: string
        }
        Update: {
          at?: string | null
          body_en?: string | null
          body_lo?: string | null
          code?: string | null
          file?: string | null
          has_img?: boolean
          imgs?: string[] | null
          lang?: string | null
          name?: string | null
          reason?: string | null
          reply_en?: string | null
          reply_lo?: string | null
          review_id?: string
          src?: string
          star?: number
          status?: string | null
          title_en?: string | null
          title_lo?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      review_jm_files: {
        Row: {
          created_at: string
          created_by: string | null
          file: string
          handles: string | null
          n: number
          undone_at: string | null
          undone_by: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          file: string
          handles?: string | null
          n: number
          undone_at?: string | null
          undone_by?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          file?: string
          handles?: string | null
          n?: number
          undone_at?: string | null
          undone_by?: string | null
        }
        Relationships: []
      }
      review_marks: {
        Row: {
          merchant_sku: string | null
          review_id: string
          shopify_file: string | null
          tags: string[] | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          merchant_sku?: string | null
          review_id: string
          shopify_file?: string | null
          tags?: string[] | null
          updated_at?: string
        }
        Update: {
          merchant_sku?: string | null
          review_id?: string
          shopify_file?: string | null
          tags?: string[] | null
          updated_at?: string
        }
        Relationships: []
      }
      review_products: {
        Row: {
          alerted_at: string | null
          below_4: boolean
          product_id: string
          seller_sku: string | null
          shop_key: string
          title: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          alerted_at?: string | null
          below_4?: boolean
          product_id: string
          seller_sku?: string | null
          shop_key: string
          title?: string | null
          updated_at?: string
        }
        Update: {
          alerted_at?: string | null
          below_4?: boolean
          product_id?: string
          seller_sku?: string | null
          shop_key?: string
          title?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      review_settings: {
        Row: {
          crawl_check_d: string | null
          id: number
          min_reviews: number
          orders_api: string
          threshold: number
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          crawl_check_d?: string | null
          id?: number
          min_reviews?: number
          orders_api?: string
          threshold?: number
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          crawl_check_d?: string | null
          id?: number
          min_reviews?: number
          orders_api?: string
          threshold?: number
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      review_shops: {
        Row: {
          api_until: string | null
          crawl_from: string | null
          crawl_until: string | null
          last_error: string | null
          last_run_at: string | null
          latest_available_date: string | null
          orders_from: string | null
          shop_key: string
          state: NonNullable<Json>
          texts_until: string | null
        }
        ComputedFields: never
        Insert: {
          api_until?: string | null
          crawl_from?: string | null
          crawl_until?: string | null
          last_error?: string | null
          last_run_at?: string | null
          latest_available_date?: string | null
          orders_from?: string | null
          shop_key: string
          state?: NonNullable<Json>
          texts_until?: string | null
        }
        Update: {
          api_until?: string | null
          crawl_from?: string | null
          crawl_until?: string | null
          last_error?: string | null
          last_run_at?: string | null
          latest_available_date?: string | null
          orders_from?: string | null
          shop_key?: string
          state?: NonNullable<Json>
          texts_until?: string | null
        }
        Relationships: []
      }
      review_sku_daily: {
        Row: {
          d: string
          product_id: string
          s1: number
          s2: number
          s3: number
          s4: number
          s5: number
          shop_key: string
          sku_id: string
        }
        ComputedFields: never
        Insert: {
          d: string
          product_id: string
          s1?: number
          s2?: number
          s3?: number
          s4?: number
          s5?: number
          shop_key: string
          sku_id: string
        }
        Update: {
          d?: string
          product_id?: string
          s1?: number
          s2?: number
          s3?: number
          s4?: number
          s5?: number
          shop_key?: string
          sku_id?: string
        }
        Relationships: []
      }
      review_skus: {
        Row: {
          product_id: string
          shop_key: string
          sku_id: string
          sku_spec: string | null
        }
        ComputedFields: never
        Insert: {
          product_id: string
          shop_key: string
          sku_id: string
          sku_spec?: string | null
        }
        Update: {
          product_id?: string
          shop_key?: string
          sku_id?: string
          sku_spec?: string | null
        }
        Relationships: []
      }
      review_snapshot: {
        Row: {
          d: string
          fetched_at: string
          product_id: string
          s1: number
          s2: number
          s3: number
          s4: number
          s5: number
          shop_key: string
        }
        ComputedFields: never
        Insert: {
          d: string
          fetched_at?: string
          product_id: string
          s1?: number
          s2?: number
          s3?: number
          s4?: number
          s5?: number
          shop_key: string
        }
        Update: {
          d?: string
          fetched_at?: string
          product_id?: string
          s1?: number
          s2?: number
          s3?: number
          s4?: number
          s5?: number
          shop_key?: string
        }
        Relationships: []
      }
      review_text_edits: {
        Row: {
          detected_at: string
          id: number
          new_content: string | null
          new_img_count: number | null
          new_review_at: string | null
          new_star: number | null
          old_content: string | null
          old_img_count: number | null
          old_review_at: string | null
          old_star: number | null
          order_id: string | null
          product_id: string | null
          review_id: string
          shop_key: string
          sku_id: string | null
          user_name: string | null
        }
        ComputedFields: never
        Insert: {
          detected_at?: string
          id?: number
          new_content?: string | null
          new_img_count?: number | null
          new_review_at?: string | null
          new_star?: number | null
          old_content?: string | null
          old_img_count?: number | null
          old_review_at?: string | null
          old_star?: number | null
          order_id?: string | null
          product_id?: string | null
          review_id: string
          shop_key: string
          sku_id?: string | null
          user_name?: string | null
        }
        Update: {
          detected_at?: string
          id?: number
          new_content?: string | null
          new_img_count?: number | null
          new_review_at?: string | null
          new_star?: number | null
          old_content?: string | null
          old_img_count?: number | null
          old_review_at?: string | null
          old_star?: number | null
          order_id?: string | null
          product_id?: string | null
          review_id?: string
          shop_key?: string
          sku_id?: string | null
          user_name?: string | null
        }
        Relationships: []
      }
      review_texts: {
        Row: {
          content: string | null
          content_zh: string | null
          img_count: number
          imgs: Json | null
          order_id: string | null
          product_id: string
          reply: string | null
          reply_zh: string | null
          review_at: string | null
          review_id: string
          seller_sku: string | null
          shop_key: string
          sku_id: string | null
          star: number
          updated_at: string
          user_name: string | null
        }
        ComputedFields: never
        Insert: {
          content?: string | null
          content_zh?: string | null
          img_count?: number
          imgs?: Json | null
          order_id?: string | null
          product_id: string
          reply?: string | null
          reply_zh?: string | null
          review_at?: string | null
          review_id: string
          seller_sku?: string | null
          shop_key: string
          sku_id?: string | null
          star: number
          updated_at?: string
          user_name?: string | null
        }
        Update: {
          content?: string | null
          content_zh?: string | null
          img_count?: number
          imgs?: Json | null
          order_id?: string | null
          product_id?: string
          reply?: string | null
          reply_zh?: string | null
          review_at?: string | null
          review_id?: string
          seller_sku?: string | null
          shop_key?: string
          sku_id?: string | null
          star?: number
          updated_at?: string
          user_name?: string | null
        }
        Relationships: []
      }
      review_uploads: {
        Row: {
          created_at: string
          file_name: string
          id: string
          products: number
          range_from: string
          range_to: string
          rows_in_range: number
          rows_text: number
          rows_total: number
          shop_key: string
          status: string
          uploaded_by: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          file_name: string
          id?: string
          products?: number
          range_from: string
          range_to: string
          rows_in_range?: number
          rows_text?: number
          rows_total?: number
          shop_key: string
          status?: string
          uploaded_by?: string | null
        }
        Update: {
          created_at?: string
          file_name?: string
          id?: string
          products?: number
          range_from?: string
          range_to?: string
          rows_in_range?: number
          rows_text?: number
          rows_total?: number
          shop_key?: string
          status?: string
          uploaded_by?: string | null
        }
        Relationships: []
      }
      sample_applications: {
        Row: {
          application_id: string
          approve_deadline: string | null
          created_at: string | null
          creator_handle: string | null
          creator_nickname: string | null
          creator_open_id: string | null
          delivered_at: string | null
          first_seen_at: string
          fulfillment_status: string | null
          last_run: string | null
          last_seen_at: string
          note: string | null
          note_at: string | null
          note_by: string | null
          order_checked_at: string | null
          order_id: string | null
          product_id: string | null
          product_title: string | null
          review_result: string | null
          review_via: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          row: Json | null
          shipment_deadline: string | null
          shipped_at: string | null
          shop_id: string
          sku_id: string | null
          sku_name: string | null
          status: string
          status_time: string | null
          tracking_number: string | null
        }
        ComputedFields: never
        Insert: {
          application_id: string
          approve_deadline?: string | null
          created_at?: string | null
          creator_handle?: string | null
          creator_nickname?: string | null
          creator_open_id?: string | null
          delivered_at?: string | null
          first_seen_at?: string
          fulfillment_status?: string | null
          last_run?: string | null
          last_seen_at?: string
          note?: string | null
          note_at?: string | null
          note_by?: string | null
          order_checked_at?: string | null
          order_id?: string | null
          product_id?: string | null
          product_title?: string | null
          review_result?: string | null
          review_via?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          row?: Json | null
          shipment_deadline?: string | null
          shipped_at?: string | null
          shop_id: string
          sku_id?: string | null
          sku_name?: string | null
          status: string
          status_time?: string | null
          tracking_number?: string | null
        }
        Update: {
          application_id?: string
          approve_deadline?: string | null
          created_at?: string | null
          creator_handle?: string | null
          creator_nickname?: string | null
          creator_open_id?: string | null
          delivered_at?: string | null
          first_seen_at?: string
          fulfillment_status?: string | null
          last_run?: string | null
          last_seen_at?: string
          note?: string | null
          note_at?: string | null
          note_by?: string | null
          order_checked_at?: string | null
          order_id?: string | null
          product_id?: string | null
          product_title?: string | null
          review_result?: string | null
          review_via?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          row?: Json | null
          shipment_deadline?: string | null
          shipped_at?: string | null
          shop_id?: string
          sku_id?: string | null
          sku_name?: string | null
          status?: string
          status_time?: string | null
          tracking_number?: string | null
        }
        Relationships: []
      }
      sample_review_cache: {
        Row: {
          columns: NonNullable<Json>
          errors: NonNullable<Json>
          fetched_at: string | null
          last_attempt_at: string | null
          last_error: string | null
          lock_until: string | null
          missing_currencies: NonNullable<Json>
          next_cursor: Json | null
          next_errors: Json | null
          next_missing: Json | null
          next_run: string | null
          next_updated_at: string | null
          order_at: string | null
          shop_id: string
          source: string | null
          track_at: string | null
          track_cursor: Json | null
          track_error: string | null
          track_since: number | null
        }
        ComputedFields: never
        Insert: {
          columns?: NonNullable<Json>
          errors?: NonNullable<Json>
          fetched_at?: string | null
          last_attempt_at?: string | null
          last_error?: string | null
          lock_until?: string | null
          missing_currencies?: NonNullable<Json>
          next_cursor?: Json | null
          next_errors?: Json | null
          next_missing?: Json | null
          next_run?: string | null
          next_updated_at?: string | null
          order_at?: string | null
          shop_id: string
          source?: string | null
          track_at?: string | null
          track_cursor?: Json | null
          track_error?: string | null
          track_since?: number | null
        }
        Update: {
          columns?: NonNullable<Json>
          errors?: NonNullable<Json>
          fetched_at?: string | null
          last_attempt_at?: string | null
          last_error?: string | null
          lock_until?: string | null
          missing_currencies?: NonNullable<Json>
          next_cursor?: Json | null
          next_errors?: Json | null
          next_missing?: Json | null
          next_run?: string | null
          next_updated_at?: string | null
          order_at?: string | null
          shop_id?: string
          source?: string | null
          track_at?: string | null
          track_cursor?: Json | null
          track_error?: string | null
          track_since?: number | null
        }
        Relationships: []
      }
      sea_inv_plan_items: {
        Row: {
          advisory: boolean
          current_qty: number
          daily_sales: number | null
          days_after: number | null
          days_before: number | null
          exec_at: string | null
          exec_message: string | null
          exec_qty: number | null
          exec_status: string
          final_qty: number | null
          id: number
          kind: string
          live_qty: number | null
          new_link: boolean
          plan_id: string
          pool: number | null
          product_id: string
          proposed_qty: number
          reason: string | null
          region: string | null
          selected: boolean
          seller_sku: string | null
          shop_id: string
          sku_id: string
          title: string | null
          tts_warehouse_id: string
          warehouse_code: string
          warnings: NonNullable<Json>
          wh_available: number | null
          wh_sku: string
        }
        ComputedFields: never
        Insert: {
          advisory?: boolean
          current_qty: number
          daily_sales?: number | null
          days_after?: number | null
          days_before?: number | null
          exec_at?: string | null
          exec_message?: string | null
          exec_qty?: number | null
          exec_status?: string
          final_qty?: number | null
          id?: number
          kind: string
          live_qty?: number | null
          new_link?: boolean
          plan_id: string
          pool?: number | null
          product_id: string
          proposed_qty: number
          reason?: string | null
          region?: string | null
          selected?: boolean
          seller_sku?: string | null
          shop_id: string
          sku_id: string
          title?: string | null
          tts_warehouse_id: string
          warehouse_code: string
          warnings?: NonNullable<Json>
          wh_available?: number | null
          wh_sku: string
        }
        Update: {
          advisory?: boolean
          current_qty?: number
          daily_sales?: number | null
          days_after?: number | null
          days_before?: number | null
          exec_at?: string | null
          exec_message?: string | null
          exec_qty?: number | null
          exec_status?: string
          final_qty?: number | null
          id?: number
          kind?: string
          live_qty?: number | null
          new_link?: boolean
          plan_id?: string
          pool?: number | null
          product_id?: string
          proposed_qty?: number
          reason?: string | null
          region?: string | null
          selected?: boolean
          seller_sku?: string | null
          shop_id?: string
          sku_id?: string
          title?: string | null
          tts_warehouse_id?: string
          warehouse_code?: string
          warnings?: NonNullable<Json>
          wh_available?: number | null
          wh_sku?: string
        }
        Relationships: [
          {
            foreignKeyName: "sea_inv_plan_items_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "sea_inv_plans"
            referencedColumns: ["id"]
          },
        ]
      }
      sea_inv_plans: {
        Row: {
          created_at: string
          created_by: string | null
          data_warnings: Json | null
          executed_at: string | null
          executed_by: string | null
          id: string
          map_diff: Json | null
          params: Json | null
          source: string
          status: string
          summary: Json | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          data_warnings?: Json | null
          executed_at?: string | null
          executed_by?: string | null
          id?: string
          map_diff?: Json | null
          params?: Json | null
          source?: string
          status?: string
          summary?: Json | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          data_warnings?: Json | null
          executed_at?: string | null
          executed_by?: string | null
          id?: string
          map_diff?: Json | null
          params?: Json | null
          source?: string
          status?: string
          summary?: Json | null
        }
        Relationships: []
      }
      sea_inv_sales_daily: {
        Row: {
          day: string
          shop_id: string
          sku_id: string
          units: number
          updated_at: string
          warehouse_id: string
        }
        ComputedFields: never
        Insert: {
          day: string
          shop_id: string
          sku_id: string
          units: number
          updated_at?: string
          warehouse_id?: string
        }
        Update: {
          day?: string
          shop_id?: string
          sku_id?: string
          units?: number
          updated_at?: string
          warehouse_id?: string
        }
        Relationships: []
      }
      sea_inv_settings: {
        Row: {
          cn_min_days: number
          cn_target_days: number
          id: number
          last_run_at: string | null
          last_run_summary: Json | null
          map_refreshed_at: string | null
          min_days: number
          min_qty: number
          reserve_per_sku: number
          short_online_days: number
          short_wh_days: number
          stock_max_age_hours: number
          target_days: number
          updated_at: string
          window_days: number
          zero_sale_min_free: number
          zero_sale_qty: number
        }
        ComputedFields: never
        Insert: {
          cn_min_days?: number
          cn_target_days?: number
          id?: number
          last_run_at?: string | null
          last_run_summary?: Json | null
          map_refreshed_at?: string | null
          min_days?: number
          min_qty?: number
          reserve_per_sku?: number
          short_online_days?: number
          short_wh_days?: number
          stock_max_age_hours?: number
          target_days?: number
          updated_at?: string
          window_days?: number
          zero_sale_min_free?: number
          zero_sale_qty?: number
        }
        Update: {
          cn_min_days?: number
          cn_target_days?: number
          id?: number
          last_run_at?: string | null
          last_run_summary?: Json | null
          map_refreshed_at?: string | null
          min_days?: number
          min_qty?: number
          reserve_per_sku?: number
          short_online_days?: number
          short_wh_days?: number
          stock_max_age_hours?: number
          target_days?: number
          updated_at?: string
          window_days?: number
          zero_sale_min_free?: number
          zero_sale_qty?: number
        }
        Relationships: []
      }
      sea_inv_shop_sync: {
        Row: {
          error: string | null
          listings_at: string | null
          orders_at: string | null
          orders_count: number | null
          orders_from: string | null
          sales_synced_day: string | null
          shop_id: string
          slots_count: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          error?: string | null
          listings_at?: string | null
          orders_at?: string | null
          orders_count?: number | null
          orders_from?: string | null
          sales_synced_day?: string | null
          shop_id: string
          slots_count?: number | null
          updated_at?: string
        }
        Update: {
          error?: string | null
          listings_at?: string | null
          orders_at?: string | null
          orders_count?: number | null
          orders_from?: string | null
          sales_synced_day?: string | null
          shop_id?: string
          slots_count?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      sea_inv_sku_map: {
        Row: {
          active: boolean
          assemble_ok: boolean
          assemble_ok_at: string | null
          assemble_ok_by: string | null
          changed_at: string | null
          first_seen_at: string
          last_seen_at: string
          prev_seller_sku: string | null
          product_id: string
          seller_sku: string
          shop_id: string
          sku_id: string
          wh_sku_override: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          assemble_ok?: boolean
          assemble_ok_at?: string | null
          assemble_ok_by?: string | null
          changed_at?: string | null
          first_seen_at?: string
          last_seen_at?: string
          prev_seller_sku?: string | null
          product_id: string
          seller_sku?: string
          shop_id: string
          sku_id: string
          wh_sku_override?: string | null
        }
        Update: {
          active?: boolean
          assemble_ok?: boolean
          assemble_ok_at?: string | null
          assemble_ok_by?: string | null
          changed_at?: string | null
          first_seen_at?: string
          last_seen_at?: string
          prev_seller_sku?: string | null
          product_id?: string
          seller_sku?: string
          shop_id?: string
          sku_id?: string
          wh_sku_override?: string | null
        }
        Relationships: []
      }
      sea_inv_slots: {
        Row: {
          committed: number
          product_id: string
          qty: number
          region: string | null
          seller_sku: string
          shop_id: string
          sku_id: string
          sold: number
          synced_at: string
          title: string | null
          tts_warehouse_id: string
        }
        ComputedFields: never
        Insert: {
          committed?: number
          product_id: string
          qty?: number
          region?: string | null
          seller_sku?: string
          shop_id: string
          sku_id: string
          sold?: number
          synced_at?: string
          title?: string | null
          tts_warehouse_id: string
        }
        Update: {
          committed?: number
          product_id?: string
          qty?: number
          region?: string | null
          seller_sku?: string
          shop_id?: string
          sku_id?: string
          sold?: number
          synced_at?: string
          title?: string | null
          tts_warehouse_id?: string
        }
        Relationships: []
      }
      sea_inv_warehouses: {
        Row: {
          code: string
          drive_folder: string | null
          drive_name_pattern: string | null
          file_config: NonNullable<Json>
          kind: string
          links: NonNullable<Json>
          name: string
          note: string | null
          provider: string
          provider_ref: string | null
          region: string | null
          sort: number
          status: string
          stock_error: string | null
          stock_file_id: string | null
          stock_file_modified: string | null
          stock_file_name: string | null
          stock_rows: number | null
          stock_source: string | null
          stock_synced_at: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          code: string
          drive_folder?: string | null
          drive_name_pattern?: string | null
          file_config?: NonNullable<Json>
          kind: string
          links?: NonNullable<Json>
          name: string
          note?: string | null
          provider: string
          provider_ref?: string | null
          region?: string | null
          sort?: number
          status?: string
          stock_error?: string | null
          stock_file_id?: string | null
          stock_file_modified?: string | null
          stock_file_name?: string | null
          stock_rows?: number | null
          stock_source?: string | null
          stock_synced_at?: string | null
          updated_at?: string
        }
        Update: {
          code?: string
          drive_folder?: string | null
          drive_name_pattern?: string | null
          file_config?: NonNullable<Json>
          kind?: string
          links?: NonNullable<Json>
          name?: string
          note?: string | null
          provider?: string
          provider_ref?: string | null
          region?: string | null
          sort?: number
          status?: string
          stock_error?: string | null
          stock_file_id?: string | null
          stock_file_modified?: string | null
          stock_file_name?: string | null
          stock_rows?: number | null
          stock_source?: string | null
          stock_synced_at?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      sea_inv_wh_stock: {
        Row: {
          available: number
          fetched_at: string
          on_hand: number | null
          product_name: string | null
          source: string
          warehouse_code: string
          wh_sku: string
        }
        ComputedFields: never
        Insert: {
          available: number
          fetched_at?: string
          on_hand?: number | null
          product_name?: string | null
          source?: string
          warehouse_code: string
          wh_sku: string
        }
        Update: {
          available?: number
          fetched_at?: string
          on_hand?: number | null
          product_name?: string | null
          source?: string
          warehouse_code?: string
          wh_sku?: string
        }
        Relationships: [
          {
            foreignKeyName: "sea_inv_wh_stock_warehouse_code_fkey"
            columns: ["warehouse_code"]
            isOneToOne: false
            referencedRelation: "sea_inv_warehouses"
            referencedColumns: ["code"]
          },
        ]
      }
      site_handovers: {
        Row: {
          country: string
          created_at: string
          creator_keys: string[]
          from_bd: string
          handover_date: string
          id: string
          note: string | null
          scope: string
          to_bd: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          country: string
          created_at?: string
          creator_keys?: string[]
          from_bd: string
          handover_date: string
          id?: string
          note?: string | null
          scope?: string
          to_bd: string
          updated_at?: string
        }
        Update: {
          country?: string
          created_at?: string
          creator_keys?: string[]
          from_bd?: string
          handover_date?: string
          id?: string
          note?: string | null
          scope?: string
          to_bd?: string
          updated_at?: string
        }
        Relationships: []
      }
      site_permission_enforcement: {
        Row: {
          country: string
          created_at: string
          enabled: boolean
          enforcement_start_date: string
          note: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          country: string
          created_at?: string
          enabled?: boolean
          enforcement_start_date: string
          note?: string | null
          updated_at?: string
        }
        Update: {
          country?: string
          created_at?: string
          enabled?: boolean
          enforcement_start_date?: string
          note?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      sku_catalog: {
        Row: {
          api_seen_at: string | null
          country: string
          decision: string | null
          detail_at: string | null
          f_row: number | null
          f_seen_at: string | null
          first_seen: string | null
          product_id: string
          product_name: string | null
          product_status: string | null
          product_update_time: number | null
          seller_sku: string
          shop_id: string | null
          sku_id: string
          sku_order: number | null
          sku_override: string | null
          updated_at: string
          variant: string | null
          verdict: string | null
        }
        ComputedFields: never
        Insert: {
          api_seen_at?: string | null
          country: string
          decision?: string | null
          detail_at?: string | null
          f_row?: number | null
          f_seen_at?: string | null
          first_seen?: string | null
          product_id: string
          product_name?: string | null
          product_status?: string | null
          product_update_time?: number | null
          seller_sku?: string
          shop_id?: string | null
          sku_id: string
          sku_order?: number | null
          sku_override?: string | null
          updated_at?: string
          variant?: string | null
          verdict?: string | null
        }
        Update: {
          api_seen_at?: string | null
          country?: string
          decision?: string | null
          detail_at?: string | null
          f_row?: number | null
          f_seen_at?: string | null
          first_seen?: string | null
          product_id?: string
          product_name?: string | null
          product_status?: string | null
          product_update_time?: number | null
          seller_sku?: string
          shop_id?: string | null
          sku_id?: string
          sku_order?: number | null
          sku_override?: string | null
          updated_at?: string
          variant?: string | null
          verdict?: string | null
        }
        Relationships: []
      }
      sku_product_map: {
        Row: {
          country: string
          created_at: string
          id: string
          merchant_sku: string
          product_id: string
          product_name: string | null
          row_no: number | null
          sku_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          country?: string
          created_at?: string
          id?: string
          merchant_sku?: string
          product_id: string
          product_name?: string | null
          row_no?: number | null
          sku_id?: string | null
          updated_at?: string
        }
        Update: {
          country?: string
          created_at?: string
          id?: string
          merchant_sku?: string
          product_id?: string
          product_name?: string | null
          row_no?: number | null
          sku_id?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      sku_sync_state: {
        Row: {
          id: string
          state: NonNullable<Json>
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          id: string
          state?: NonNullable<Json>
          updated_at?: string
        }
        Update: {
          id?: string
          state?: NonNullable<Json>
          updated_at?: string
        }
        Relationships: []
      }
      sp_ad_days: {
        Row: {
          day: string
          file: string
          site: string
          updated_at: string
          updated_by: string
          usd: number
        }
        ComputedFields: never
        Insert: {
          day: string
          file?: string
          site: string
          updated_at?: string
          updated_by?: string
          usd: number
        }
        Update: {
          day?: string
          file?: string
          site?: string
          updated_at?: string
          updated_by?: string
          usd?: number
        }
        Relationships: []
      }
      sp_adjustments: {
        Row: {
          amount: number
          batch_id: number
          dim: string
          fee_type: string
          line: number
          note: string
          order_id: string
          scene: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          batch_id: number
          dim: string
          fee_type: string
          line: number
          note: string
          order_id: string
          scene: string
        }
        Update: {
          amount?: number
          batch_id?: number
          dim?: string
          fee_type?: string
          line?: number
          note?: string
          order_id?: string
          scene?: string
        }
        Relationships: [
          {
            foreignKeyName: "sp_adjustments_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "sp_batches"
            referencedColumns: ["id"]
          },
        ]
      }
      sp_batches: {
        Row: {
          activated_at: string | null
          created_at: string
          created_by: string
          facts: NonNullable<Json>
          file: string
          hash: string
          id: number
          key: string
          kind: string
          lines: number
          meta: NonNullable<Json>
          off_chain: boolean
          pruned_at: string | null
          replaced_at: string | null
          site: string
          source: string
          status: string
        }
        ComputedFields: never
        Insert: {
          activated_at?: string | null
          created_at?: string
          created_by?: string
          facts?: NonNullable<Json>
          file: string
          hash: string
          id?: never
          key: string
          kind: string
          lines: number
          meta?: NonNullable<Json>
          off_chain?: boolean
          pruned_at?: string | null
          replaced_at?: string | null
          site: string
          source?: string
          status?: string
        }
        Update: {
          activated_at?: string | null
          created_at?: string
          created_by?: string
          facts?: NonNullable<Json>
          file?: string
          hash?: string
          id?: never
          key?: string
          kind?: string
          lines?: number
          meta?: NonNullable<Json>
          off_chain?: boolean
          pruned_at?: string | null
          replaced_at?: string | null
          site?: string
          source?: string
          status?: string
        }
        Relationships: []
      }
      sp_feishu_snapshot: {
        Row: {
          data: NonNullable<Json>
          id: number
          synced_at: string
        }
        ComputedFields: never
        Insert: {
          data: NonNullable<Json>
          id: number
          synced_at?: string
        }
        Update: {
          data?: NonNullable<Json>
          id?: number
          synced_at?: string
        }
        Relationships: []
      }
      sp_income_lines: {
        Row: {
          batch_id: number
          d: string
          f0: number | null
          f1: number | null
          f10: number | null
          f11: number | null
          f12: number | null
          f13: number | null
          f14: number | null
          f15: number | null
          f16: number | null
          f17: number | null
          f18: number | null
          f19: number | null
          f2: number | null
          f20: number | null
          f21: number | null
          f22: number | null
          f23: number | null
          f24: number | null
          f25: number | null
          f26: number | null
          f27: number | null
          f28: number | null
          f29: number | null
          f3: number | null
          f30: number | null
          f31: number | null
          f32: number | null
          f33: number | null
          f34: number | null
          f35: number | null
          f36: number | null
          f37: number | null
          f38: number | null
          f39: number | null
          f4: number | null
          f5: number | null
          f6: number | null
          f7: number | null
          f8: number | null
          f9: number | null
          line: number
          order_id: string
        }
        ComputedFields: never
        Insert: {
          batch_id: number
          d: string
          f0?: number | null
          f1?: number | null
          f10?: number | null
          f11?: number | null
          f12?: number | null
          f13?: number | null
          f14?: number | null
          f15?: number | null
          f16?: number | null
          f17?: number | null
          f18?: number | null
          f19?: number | null
          f2?: number | null
          f20?: number | null
          f21?: number | null
          f22?: number | null
          f23?: number | null
          f24?: number | null
          f25?: number | null
          f26?: number | null
          f27?: number | null
          f28?: number | null
          f29?: number | null
          f3?: number | null
          f30?: number | null
          f31?: number | null
          f32?: number | null
          f33?: number | null
          f34?: number | null
          f35?: number | null
          f36?: number | null
          f37?: number | null
          f38?: number | null
          f39?: number | null
          f4?: number | null
          f5?: number | null
          f6?: number | null
          f7?: number | null
          f8?: number | null
          f9?: number | null
          line: number
          order_id: string
        }
        Update: {
          batch_id?: number
          d?: string
          f0?: number | null
          f1?: number | null
          f10?: number | null
          f11?: number | null
          f12?: number | null
          f13?: number | null
          f14?: number | null
          f15?: number | null
          f16?: number | null
          f17?: number | null
          f18?: number | null
          f19?: number | null
          f2?: number | null
          f20?: number | null
          f21?: number | null
          f22?: number | null
          f23?: number | null
          f24?: number | null
          f25?: number | null
          f26?: number | null
          f27?: number | null
          f28?: number | null
          f29?: number | null
          f3?: number | null
          f30?: number | null
          f31?: number | null
          f32?: number | null
          f33?: number | null
          f34?: number | null
          f35?: number | null
          f36?: number | null
          f37?: number | null
          f38?: number | null
          f39?: number | null
          f4?: number | null
          f5?: number | null
          f6?: number | null
          f7?: number | null
          f8?: number | null
          f9?: number | null
          line?: number
          order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sp_income_lines_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "sp_batches"
            referencedColumns: ["id"]
          },
        ]
      }
      sp_locks: {
        Row: {
          costs: Json | null
          locked_at: string
          locked_by: string
          result: NonNullable<Json>
          site: string
          source: string
          ym: string
        }
        ComputedFields: never
        Insert: {
          costs?: Json | null
          locked_at?: string
          locked_by?: string
          result: NonNullable<Json>
          site: string
          source: string
          ym: string
        }
        Update: {
          costs?: Json | null
          locked_at?: string
          locked_by?: string
          result?: NonNullable<Json>
          site?: string
          source?: string
          ym?: string
        }
        Relationships: []
      }
      sp_order_facts: {
        Row: {
          batch_id: number | null
          dirty: boolean
          doc: NonNullable<Json>
          pruned: boolean
          refreshed_at: string | null
          site: string
          ym: string
        }
        ComputedFields: never
        Insert: {
          batch_id?: number | null
          dirty?: boolean
          doc?: NonNullable<Json>
          pruned?: boolean
          refreshed_at?: string | null
          site: string
          ym: string
        }
        Update: {
          batch_id?: number | null
          dirty?: boolean
          doc?: NonNullable<Json>
          pruned?: boolean
          refreshed_at?: string | null
          site?: string
          ym?: string
        }
        Relationships: [
          {
            foreignKeyName: "sp_order_facts_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "sp_batches"
            referencedColumns: ["id"]
          },
        ]
      }
      sp_order_lines: {
        Row: {
          act: number | null
          batch_id: number
          d: string
          est: number | null
          flags: number
          line: number
          order_id: string
          qty: number
          sku: string
          sub: number | null
          v: number | null
        }
        ComputedFields: never
        Insert: {
          act?: number | null
          batch_id: number
          d: string
          est?: number | null
          flags: number
          line: number
          order_id: string
          qty: number
          sku: string
          sub?: number | null
          v?: number | null
        }
        Update: {
          act?: number | null
          batch_id?: number
          d?: string
          est?: number | null
          flags?: number
          line?: number
          order_id?: string
          qty?: number
          sku?: string
          sub?: number | null
          v?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "sp_order_lines_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "sp_batches"
            referencedColumns: ["id"]
          },
        ]
      }
      sp_rates: {
        Row: {
          from_day: string
          rate: number
          site: string
          to_day: string | null
        }
        ComputedFields: never
        Insert: {
          from_day: string
          rate: number
          site: string
          to_day?: string | null
        }
        Update: {
          from_day?: string
          rate?: number
          site?: string
          to_day?: string | null
        }
        Relationships: []
      }
      staff_sheets: {
        Row: {
          active: boolean
          created_at: string
          id: string
          left_date: string | null
          name: string
          role: string
          sheet_name: string
          sort_order: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          left_date?: string | null
          name: string
          role?: string
          sheet_name: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          left_date?: string | null
          name?: string
          role?: string
          sheet_name?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: []
      }
      staff_site_permissions: {
        Row: {
          country: string
          created_at: string
          created_by: string | null
          end_date: string | null
          id: string
          note: string | null
          staff_name: string
          start_date: string
          updated_at: string
          valid_range: unknown
        }
        ComputedFields: never
        Insert: {
          country: string
          created_at?: string
          created_by?: string | null
          end_date?: string | null
          id?: string
          note?: string | null
          staff_name: string
          start_date: string
          updated_at?: string
          valid_range?: never
        }
        Update: {
          country?: string
          created_at?: string
          created_by?: string | null
          end_date?: string | null
          id?: string
          note?: string | null
          staff_name?: string
          start_date?: string
          updated_at?: string
          valid_range?: never
        }
        Relationships: []
      }
      staff_vid_map: {
        Row: {
          country: string
          created_at: string
          id: string
          registered_sku: string | null
          source_sheet: string | null
          source_type: string
          staff_name: string
          updated_at: string
          vid: string
        }
        ComputedFields: never
        Insert: {
          country?: string
          created_at?: string
          id?: string
          registered_sku?: string | null
          source_sheet?: string | null
          source_type: string
          staff_name: string
          updated_at?: string
          vid: string
        }
        Update: {
          country?: string
          created_at?: string
          id?: string
          registered_sku?: string | null
          source_sheet?: string | null
          source_type?: string
          staff_name?: string
          updated_at?: string
          vid?: string
        }
        Relationships: []
      }
      tc_plan_creators: {
        Row: {
          content: number | null
          handle: string
          showcase: number | null
          status: string | null
          tc_id: string
        }
        ComputedFields: never
        Insert: {
          content?: number | null
          handle: string
          showcase?: number | null
          status?: string | null
          tc_id: string
        }
        Update: {
          content?: number | null
          handle?: string
          showcase?: number | null
          status?: string | null
          tc_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tc_plan_creators_tc_id_fkey"
            columns: ["tc_id"]
            isOneToOne: false
            referencedRelation: "tc_plans"
            referencedColumns: ["tc_id"]
          },
        ]
      }
      tc_plan_products: {
        Row: {
          ads_rate: number | null
          product_id: string
          rate: number | null
          status: string | null
          tc_id: string
          title: string | null
        }
        ComputedFields: never
        Insert: {
          ads_rate?: number | null
          product_id: string
          rate?: number | null
          status?: string | null
          tc_id: string
          title?: string | null
        }
        Update: {
          ads_rate?: number | null
          product_id?: string
          rate?: number | null
          status?: string | null
          tc_id?: string
          title?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tc_plan_products_tc_id_fkey"
            columns: ["tc_id"]
            isOneToOne: false
            referencedRelation: "tc_plans"
            referencedColumns: ["tc_id"]
          },
        ]
      }
      tc_plans: {
        Row: {
          content: number | null
          created_at: string | null
          creator_bd: string
          creator_src: string
          detail_at: string | null
          detail_sig: string | null
          end_at: string | null
          has_sample: boolean | null
          invited: number | null
          last_seen: string | null
          live: boolean
          name: string
          products: number | null
          sample_auto: boolean | null
          shop_id: string
          showcase: number | null
          sig: string | null
          start_at: string | null
          tc_id: string
          type: string | null
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          content?: number | null
          created_at?: string | null
          creator_bd?: string
          creator_src?: string
          detail_at?: string | null
          detail_sig?: string | null
          end_at?: string | null
          has_sample?: boolean | null
          invited?: number | null
          last_seen?: string | null
          live?: boolean
          name?: string
          products?: number | null
          sample_auto?: boolean | null
          shop_id: string
          showcase?: number | null
          sig?: string | null
          start_at?: string | null
          tc_id: string
          type?: string | null
          updated_at?: string | null
        }
        Update: {
          content?: number | null
          created_at?: string | null
          creator_bd?: string
          creator_src?: string
          detail_at?: string | null
          detail_sig?: string | null
          end_at?: string | null
          has_sample?: boolean | null
          invited?: number | null
          last_seen?: string | null
          live?: boolean
          name?: string
          products?: number | null
          sample_auto?: boolean | null
          shop_id?: string
          showcase?: number | null
          sig?: string | null
          start_at?: string | null
          tc_id?: string
          type?: string | null
          updated_at?: string | null
        }
        Relationships: []
      }
      tiktok_comment_sync_state: {
        Row: {
          advertiser_id: string
          last_run_at: string
          last_synced_until: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          advertiser_id: string
          last_run_at?: string
          last_synced_until?: string | null
          updated_at?: string
        }
        Update: {
          advertiser_id?: string
          last_run_at?: string
          last_synced_until?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      tiktok_comments: {
        Row: {
          advertiser_id: string
          avatar_url: string | null
          comment_create_time: string | null
          comment_id: string
          comment_type: string | null
          country: string | null
          created_at: string
          id: string
          like_count: number
          parent_comment_id: string | null
          pulled_at: string
          reply_count: number
          text: string | null
          text_zh: string | null
          updated_at: string
          username: string | null
          vid: string | null
        }
        ComputedFields: never
        Insert: {
          advertiser_id: string
          avatar_url?: string | null
          comment_create_time?: string | null
          comment_id: string
          comment_type?: string | null
          country?: string | null
          created_at?: string
          id?: string
          like_count?: number
          parent_comment_id?: string | null
          pulled_at?: string
          reply_count?: number
          text?: string | null
          text_zh?: string | null
          updated_at?: string
          username?: string | null
          vid?: string | null
        }
        Update: {
          advertiser_id?: string
          avatar_url?: string | null
          comment_create_time?: string | null
          comment_id?: string
          comment_type?: string | null
          country?: string | null
          created_at?: string
          id?: string
          like_count?: number
          parent_comment_id?: string | null
          pulled_at?: string
          reply_count?: number
          text?: string | null
          text_zh?: string | null
          updated_at?: string
          username?: string | null
          vid?: string | null
        }
        Relationships: []
      }
      tiktok_connections: {
        Row: {
          access_token: string
          advertiser_ids: string[]
          bc_id: string | null
          bc_name: string | null
          created_at: string
          expires_at: string | null
          id: string
          label: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          access_token: string
          advertiser_ids?: string[]
          bc_id?: string | null
          bc_name?: string | null
          created_at?: string
          expires_at?: string | null
          id?: string
          label: string
          updated_at?: string
        }
        Update: {
          access_token?: string
          advertiser_ids?: string[]
          bc_id?: string | null
          bc_name?: string | null
          created_at?: string
          expires_at?: string | null
          id?: string
          label?: string
          updated_at?: string
        }
        Relationships: []
      }
      tts_apps: {
        Row: {
          app_key: string
          app_secret: string
          code: string
          created_at: string
          name: string
          service_id: string
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          app_key?: string
          app_secret?: string
          code: string
          created_at?: string
          name: string
          service_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          app_key?: string
          app_secret?: string
          code?: string
          created_at?: string
          name?: string
          service_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      tts_finance_statements: {
        Row: {
          currency: string | null
          raw: NonNullable<Json>
          shop_id: string
          statement_id: string
          statement_time: string | null
          tx_count: number | null
          tx_synced_at: string | null
        }
        ComputedFields: never
        Insert: {
          currency?: string | null
          raw: NonNullable<Json>
          shop_id: string
          statement_id: string
          statement_time?: string | null
          tx_count?: number | null
          tx_synced_at?: string | null
        }
        Update: {
          currency?: string | null
          raw?: NonNullable<Json>
          shop_id?: string
          statement_id?: string
          statement_time?: string | null
          tx_count?: number | null
          tx_synced_at?: string | null
        }
        Relationships: []
      }
      tts_finance_tx: {
        Row: {
          order_create_time: string | null
          order_id: string | null
          raw: NonNullable<Json>
          shop_id: string
          statement_id: string
          statement_time: string | null
          synced_at: string
          tx_id: string
          tx_type: string | null
        }
        ComputedFields: never
        Insert: {
          order_create_time?: string | null
          order_id?: string | null
          raw: NonNullable<Json>
          shop_id: string
          statement_id: string
          statement_time?: string | null
          synced_at?: string
          tx_id: string
          tx_type?: string | null
        }
        Update: {
          order_create_time?: string | null
          order_id?: string | null
          raw?: NonNullable<Json>
          shop_id?: string
          statement_id?: string
          statement_time?: string | null
          synced_at?: string
          tx_id?: string
          tx_type?: string | null
        }
        Relationships: []
      }
      tts_orders: {
        Row: {
          create_time: string | null
          order_id: string
          raw: NonNullable<Json>
          returns: Json | null
          shop_id: string
          status: string | null
          synced_at: string
          update_time: string | null
        }
        ComputedFields: never
        Insert: {
          create_time?: string | null
          order_id: string
          raw: NonNullable<Json>
          returns?: Json | null
          shop_id: string
          status?: string | null
          synced_at?: string
          update_time?: string | null
        }
        Update: {
          create_time?: string | null
          order_id?: string
          raw?: NonNullable<Json>
          returns?: Json | null
          shop_id?: string
          status?: string | null
          synced_at?: string
          update_time?: string | null
        }
        Relationships: []
      }
      tts_shops: {
        Row: {
          access_expires_at: string | null
          access_token: string
          app_code: string
          authorized_by: string | null
          authorizer_open_id: string | null
          contact_info: Json | null
          created_at: string
          daily_sync: boolean
          id: string
          last_refresh_at: string | null
          last_refresh_error: string | null
          refresh_expires_at: string | null
          refresh_token: string
          region: string | null
          scopes: string[]
          seller_base_region: string | null
          seller_name: string | null
          seller_type: string | null
          shop_cipher: string
          shop_code: string | null
          shop_id: string
          shop_name: string | null
          status: string
          updated_at: string
          user_type: number | null
        }
        ComputedFields: never
        Insert: {
          access_expires_at?: string | null
          access_token: string
          app_code: string
          authorized_by?: string | null
          authorizer_open_id?: string | null
          contact_info?: Json | null
          created_at?: string
          daily_sync?: boolean
          id?: string
          last_refresh_at?: string | null
          last_refresh_error?: string | null
          refresh_expires_at?: string | null
          refresh_token: string
          region?: string | null
          scopes?: string[]
          seller_base_region?: string | null
          seller_name?: string | null
          seller_type?: string | null
          shop_cipher: string
          shop_code?: string | null
          shop_id: string
          shop_name?: string | null
          status?: string
          updated_at?: string
          user_type?: number | null
        }
        Update: {
          access_expires_at?: string | null
          access_token?: string
          app_code?: string
          authorized_by?: string | null
          authorizer_open_id?: string | null
          contact_info?: Json | null
          created_at?: string
          daily_sync?: boolean
          id?: string
          last_refresh_at?: string | null
          last_refresh_error?: string | null
          refresh_expires_at?: string | null
          refresh_token?: string
          region?: string | null
          scopes?: string[]
          seller_base_region?: string | null
          seller_name?: string | null
          seller_type?: string | null
          shop_cipher?: string
          shop_code?: string | null
          shop_id?: string
          shop_name?: string | null
          status?: string
          updated_at?: string
          user_type?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "tts_shops_app_code_fkey"
            columns: ["app_code"]
            isOneToOne: false
            referencedRelation: "tts_apps"
            referencedColumns: ["code"]
          },
        ]
      }
      tts_sync_state: {
        Row: {
          cursor: Json | null
          kind: string
          last_error: string | null
          last_ok_at: string | null
          last_run_at: string | null
          shop_id: string
          unknown_fields: NonNullable<Json>
          watermark: string | null
        }
        ComputedFields: never
        Insert: {
          cursor?: Json | null
          kind: string
          last_error?: string | null
          last_ok_at?: string | null
          last_run_at?: string | null
          shop_id: string
          unknown_fields?: NonNullable<Json>
          watermark?: string | null
        }
        Update: {
          cursor?: Json | null
          kind?: string
          last_error?: string | null
          last_ok_at?: string | null
          last_run_at?: string | null
          shop_id?: string
          unknown_fields?: NonNullable<Json>
          watermark?: string | null
        }
        Relationships: []
      }
      vp_accounts: {
        Row: {
          access_expires_at: string | null
          access_token: string
          app_code: string
          authorized_by: string
          avatar_url: string | null
          created_at: string
          daily_limit: number | null
          granted_scopes: string[]
          id: string
          last_error: string | null
          last_quota: string | null
          open_id: string
          refresh_expires_at: string | null
          refresh_token: string
          region: string | null
          updated_at: string
          user_type: string | null
          username: string
        }
        ComputedFields: never
        Insert: {
          access_expires_at?: string | null
          access_token: string
          app_code: string
          authorized_by?: string
          avatar_url?: string | null
          created_at?: string
          daily_limit?: number | null
          granted_scopes?: string[]
          id?: string
          last_error?: string | null
          last_quota?: string | null
          open_id: string
          refresh_expires_at?: string | null
          refresh_token: string
          region?: string | null
          updated_at?: string
          user_type?: string | null
          username?: string
        }
        Update: {
          access_expires_at?: string | null
          access_token?: string
          app_code?: string
          authorized_by?: string
          avatar_url?: string | null
          created_at?: string
          daily_limit?: number | null
          granted_scopes?: string[]
          id?: string
          last_error?: string | null
          last_quota?: string | null
          open_id?: string
          refresh_expires_at?: string | null
          refresh_token?: string
          region?: string | null
          updated_at?: string
          user_type?: string | null
          username?: string
        }
        Relationships: [
          {
            foreignKeyName: "vp_accounts_app_code_fkey"
            columns: ["app_code"]
            isOneToOne: false
            referencedRelation: "tts_apps"
            referencedColumns: ["code"]
          },
        ]
      }
      vp_jobs: {
        Row: {
          account_id: string | null
          anchor_title: string
          caption: string
          client_key: string
          cover_ms: number | null
          cover_uri: string | null
          created_at: string
          created_by: string
          duration_ms: number | null
          error: string | null
          file_id: string
          file_name: string
          id: string
          is_ai: boolean
          mode: string
          music_id: string | null
          music_title: string | null
          precheck: Json | null
          precheck_task_id: string | null
          product_id: string
          product_image: string | null
          product_title: string
          publish_started_at: string | null
          published_at: string | null
          published_by: string | null
          scheduled_at: string | null
          status: string
          thumb: string | null
          updated_at: string
          upload_id: string | null
          username: string
          video_id: string | null
        }
        ComputedFields: never
        Insert: {
          account_id?: string | null
          anchor_title: string
          caption?: string
          client_key: string
          cover_ms?: number | null
          cover_uri?: string | null
          created_at?: string
          created_by?: string
          duration_ms?: number | null
          error?: string | null
          file_id: string
          file_name?: string
          id?: string
          is_ai?: boolean
          mode: string
          music_id?: string | null
          music_title?: string | null
          precheck?: Json | null
          precheck_task_id?: string | null
          product_id: string
          product_image?: string | null
          product_title?: string
          publish_started_at?: string | null
          published_at?: string | null
          published_by?: string | null
          scheduled_at?: string | null
          status: string
          thumb?: string | null
          updated_at?: string
          upload_id?: string | null
          username?: string
          video_id?: string | null
        }
        Update: {
          account_id?: string | null
          anchor_title?: string
          caption?: string
          client_key?: string
          cover_ms?: number | null
          cover_uri?: string | null
          created_at?: string
          created_by?: string
          duration_ms?: number | null
          error?: string | null
          file_id?: string
          file_name?: string
          id?: string
          is_ai?: boolean
          mode?: string
          music_id?: string | null
          music_title?: string | null
          precheck?: Json | null
          precheck_task_id?: string | null
          product_id?: string
          product_image?: string | null
          product_title?: string
          publish_started_at?: string | null
          published_at?: string | null
          published_by?: string | null
          scheduled_at?: string | null
          status?: string
          thumb?: string | null
          updated_at?: string
          upload_id?: string | null
          username?: string
          video_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "vp_jobs_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "vp_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "vp_jobs_upload_id_fkey"
            columns: ["upload_id"]
            isOneToOne: true
            referencedRelation: "vp_uploads"
            referencedColumns: ["id"]
          },
        ]
      }
      vp_oauth_states: {
        Row: {
          app_code: string
          created_at: string
          created_by: string
          state_token: string
          used_at: string | null
        }
        ComputedFields: never
        Insert: {
          app_code: string
          created_at?: string
          created_by?: string
          state_token: string
          used_at?: string | null
        }
        Update: {
          app_code?: string
          created_at?: string
          created_by?: string
          state_token?: string
          used_at?: string | null
        }
        Relationships: []
      }
      vp_tag_groups: {
        Row: {
          id: string
          name: string
          tags: string[]
          updated_at: string
          updated_by: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          name: string
          tags?: string[]
          updated_at?: string
          updated_by?: string
        }
        Update: {
          id?: string
          name?: string
          tags?: string[]
          updated_at?: string
          updated_by?: string
        }
        Relationships: []
      }
      vp_uploads: {
        Row: {
          account_id: string
          chunks: number
          chunks_done: number
          created_at: string
          created_by: string
          file_id: string | null
          file_name: string
          id: string
          mime: string
          size_bytes: number
          upload_token: string | null
          upload_url: string | null
        }
        ComputedFields: never
        Insert: {
          account_id: string
          chunks: number
          chunks_done?: number
          created_at?: string
          created_by?: string
          file_id?: string | null
          file_name: string
          id?: string
          mime: string
          size_bytes: number
          upload_token?: string | null
          upload_url?: string | null
        }
        Update: {
          account_id?: string
          chunks?: number
          chunks_done?: number
          created_at?: string
          created_by?: string
          file_id?: string | null
          file_name?: string
          id?: string
          mime?: string
          size_bytes?: number
          upload_token?: string | null
          upload_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "vp_uploads_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "vp_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      ad_upload_agg: {
        Row: {
          account_name: string | null
          clicks: number | null
          cost: number | null
          cost_usd: number | null
          country: string | null
          created_at: string | null
          creative_type: string | null
          currency: string | null
          gmv_usd: number | null
          gross_revenue: number | null
          id: string | null
          impressions: number | null
          month: string | null
          orders: number | null
          posted_at: string | null
          product_id: string | null
          rows_count: number | null
          upload_id: string | null
          usd_rate: number | null
          vid: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      aff_order_calc: {
        Row: {
          act_ads: number | null
          act_base: number | null
          act_comm: number | null
          act_partner: number | null
          ads_rate: number | null
          ads_usd: number | null
          base: number | null
          base_usd: number | null
          both_comm: boolean | null
          campaign_id: string | null
          content_id: string | null
          content_type: string | null
          created_at: string | null
          currency: string | null
          est_ads: number | null
          est_base: number | null
          est_comm: number | null
          est_partner: number | null
          fully_return: boolean | null
          gmv_usd: number | null
          handle: string | null
          kind: string | null
          nat_est: number | null
          nat_rate: number | null
          nat_usd: number | null
          ok: boolean | null
          open_id: string | null
          order_date: string | null
          order_id: string | null
          owner_bd: string | null
          partner_rate: number | null
          price: number | null
          product_id: string | null
          qty: number | null
          rate: number | null
          read_at: string | null
          seller_sku: string | null
          shop_id: string | null
          sku_id: string | null
          status: string | null
          tc_id: string | null
          usd_rate: number | null
        }
        ComputedFields: never
        Relationships: []
      }
      attribution_creator_audit: {
        Row: {
          最早动作日: string | null
          最近动作日: string | null
          占位日期行数: number | null
          备注: string | null
          带vid行数: number | null
          归一化昵称: string | null
          归属转移次数: number | null
          当前归属bd: string | null
          无日期行数: number | null
          来源类型: string | null
          来源表: string | null
          用户名: string | null
          登记人数: number | null
          登记行数: number | null
          登记过的同事: string | null
          站点: string | null
          达人昵称: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      attribution_posted_at_gap: {
        Row: {
          country: string | null
          missing_gmv_pct: number | null
          missing_gmv_usd: number | null
          missing_rows: number | null
          month: string | null
          need_posted_at_rows: number | null
          no_posted_at_by_design_usd: number | null
          pending_gmv_pct_of_total: number | null
          pending_gmv_usd: number | null
          total_gmv_usd: number | null
          total_rows: number | null
        }
        ComputedFields: never
        Relationships: []
      }
      attribution_protection_check_90d: {
        Row: {
          country: string | null
          diff_kind: string | null
          display_name: string | null
          engine_owner_bd: string | null
          engine_owner_last_date: string | null
          engine_transfer_count: number | null
          match_key: string | null
          sql_grab_count: number | null
          sql_owner_bd: string | null
          sql_owner_last_date: string | null
          sql_transfer_count: number | null
        }
        ComputedFields: never
        Relationships: []
      }
      attribution_vid_audit: {
        Row: {
          vid: string | null
          来源类型: string | null
          来源表: string | null
          用户名: string | null
          登记sku: string | null
          登记人: string | null
          登记日期: string | null
          站点: string | null
          表内行号: number | null
          角色: string | null
          达人昵称: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      creator_stage_ownership_diff: {
        Row: {
          country: string | null
          creator_key: string | null
          current_owner_bd: string | null
          diff_kind: string | null
          display_name: string | null
          stage_owner_bd: string | null
          stage_start_date: string | null
          stage_type: string | null
          transfer_count: number | null
        }
        ComputedFields: never
        Relationships: []
      }
    }
    Functions: {
      ai_db_query: { Args: { max_rows?: number; q: string }; Returns: Json }
      ai_db_refresh_grants: { Args: Record<PropertyKey, never>; Returns: Json }
      ai_key_ok: { Args: Record<PropertyKey, never>; Returns: boolean }
      ai_reader_refresh_grants: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      ai_review_jm_fill: { Args: { p_days?: number }; Returns: Json }
      ai_review_jm_set: { Args: { p_rows: Json }; Returns: Json }
      ai_review_marks_set: { Args: { p_rows: Json }; Returns: Json }
      attr_ctx_for_keys: {
        Args: { _names: string[]; _vids: string[] }
        Returns: Json
      }
      attr_margin_pull: {
        Args: { p_month: string; p_site: string }
        Returns: undefined
      }
      attr_unmatched_aliases: {
        Args: Record<PropertyKey, never>
        Returns: {
          country: string
          handle_norm: string
          nickname_norm: string
        }[]
      }
      attr_unmatched_daily: {
        Args: { _end: string; _start: string }
        Returns: Json
      }
      attr_unmatched_fill: { Args: { _run_id: string }; Returns: number }
      attr_unmatched_trend: { Args: { _months: string[] }; Returns: Json }
      attr_vid_bigint: { Args: { _v: string }; Returns: number }
      attribution_agg_move_zero: { Args: { _month: string }; Returns: number }
      attribution_apply_run: {
        Args: { _month: string; _run_id: string }
        Returns: {
          bucket: string
          cost_native: number
          cost_usd: number
          country: string
          creators: number
          currency: string
          gmv_native: number
          gmv_usd: number
          has_rate: boolean
          match_type: string
          orders: number
          role: string
          rows_count: number
          staff: string
          vids: number
        }[]
      }
      attribution_apply_run_countries: {
        Args: { _month: string }
        Returns: string[]
      }
      attribution_apply_run_country: {
        Args: { _country: string; _month: string; _run_id: string }
        Returns: number
      }
      attribution_backfill_agg_usd: {
        Args: { _limit?: number }
        Returns: number
      }
      attribution_build_upload_agg: {
        Args: { _upload_id: string }
        Returns: {
          agg_rows: number
          raw_rows: number
        }[]
      }
      attribution_build_upload_agg_part: {
        Args: { _part: number; _parts: number; _upload_id: string }
        Returns: {
          agg_rows: number
          raw_rows: number
        }[]
      }
      attribution_clear_upload_agg: {
        Args: { _upload_id: string }
        Returns: number
      }
      attribution_commit_chunk: {
        Args: { _chunk: number; _country: string; _rows: Json; _run_id: string }
        Returns: number
      }
      attribution_drop_chunk: {
        Args: { _chunk: number; _country: string; _run_id: string }
        Returns: number
      }
      attribution_finalize_mark: {
        Args: { _upload_id: string }
        Returns: {
          agg_rows: number
          missing_currencies: string[]
          raw_rows: number
          total_cost_usd: number
          total_revenue_usd: number
        }[]
      }
      attribution_finalize_upload: {
        Args: { _upload_id: string }
        Returns: {
          agg_rows: number
          missing_currencies: string[]
          raw_rows: number
          total_cost_usd: number
          total_revenue_usd: number
        }[]
      }
      attribution_identity_gmv_names: {
        Args: { _country?: string; _months?: number }
        Returns: {
          account_name: string
          country: string
          month: string
          vid: string
        }[]
      }
      attribution_lookup: {
        Args: { _limit?: number; _offset?: number; _q: string }
        Returns: Json
      }
      attribution_month_key_count: { Args: { _month: string }; Returns: number }
      attribution_month_keys: {
        Args: { _limit?: number; _month: string; _offset?: number }
        Returns: {
          account_name: string
          country: string
          creative_type: string
          posted_at: string
          vid: string
        }[]
      }
      attribution_month_keys_ext: {
        Args: { _month: string }
        Returns: {
          account_name: string
          country: string
          creative_type: string
          ctype: string
          is_candidate: boolean
          posted_at: string
          vid: string
        }[]
      }
      attribution_month_keys_json: {
        Args: { _limit?: number; _month: string; _offset?: number }
        Returns: Json
      }
      attribution_month_reconcile: {
        Args: { _month: string; _run_id?: string }
        Returns: {
          bucket: string
          creative_type: string
          gmv_native: number
          gmv_usd: number
          keys_count: number
          no_rate_rows: number
          rows_count: number
          scope: string
        }[]
      }
      attribution_needs_posted_at: {
        Args: { _creative_type: string }
        Returns: boolean
      }
      attribution_next_chunk_json: { Args: { _run_id: string }; Returns: Json }
      attribution_norm_creative_type: {
        Args: { _raw: string }
        Returns: string
      }
      attribution_norm_name: { Args: { _s: string }; Returns: string }
      attribution_norm_site: { Args: { _s: string }; Returns: string }
      attribution_protection_owner_90d: {
        Args: { _country?: string; _protection_days?: number }
        Returns: {
          country: string
          first_date: string
          grab_count: number
          match_key: string
          owner_bd: string
          owner_last_date: string
          transfer_count: number
        }[]
      }
      attribution_purge_upload_rows: {
        Args: { _upload_id: string }
        Returns: number
      }
      attribution_rebuild_agg_usd: { Args: { _month: string }; Returns: number }
      attribution_registry_matrix: {
        Args: Record<PropertyKey, never>
        Returns: {
          country: string
          creators: number
          role: string
          staff_name: string
          vids: number
        }[]
      }
      attribution_run_by_type: {
        Args: { _run_id: string }
        Returns: {
          bucket: string
          cost_usd: number
          country: string
          creative_type: string
          creators: number
          gmv_usd: number
          orders: number
          rows_count: number
          vids: number
        }[]
      }
      attribution_run_compact: {
        Args: { _run_id: string }
        Returns: {
          bucket: string
          cost_native: number
          cost_usd: number
          country: string
          creators: number
          currency: string
          gmv_native: number
          gmv_usd: number
          has_rate: boolean
          match_type: string
          orders: number
          role: string
          rows_count: number
          staff: string
          vids: number
        }[]
      }
      attribution_run_distinct: {
        Args: { _run_id: string }
        Returns: {
          country: string
          creators: number
          role: string
          scope: string
          staff: string
          vids: number
        }[]
      }
      attribution_run_owner_by_vid: {
        Args: { _run_id: string }
        Returns: {
          bucket: string
          country: string
          gmv_usd: number
          match_type: string
          role: string
          staff: string
          vid: string
        }[]
      }
      attribution_run_unmatched_by_creator_json: {
        Args: { _limit?: number; _offset?: number; _run_id: string }
        Returns: Json
      }
      attribution_run_unmatched_top: {
        Args: { _limit?: number; _run_id: string }
        Returns: {
          account_name: string
          country: string
          gmv: number
          rows_count: number
        }[]
      }
      attribution_runs_fail_stale: {
        Args: { _minutes?: number }
        Returns: number
      }
      attribution_runs_prune: {
        Args: { _keep?: number; _month: string }
        Returns: number
      }
      attribution_seed_run_keys: {
        Args: { _chunk_size?: number; _month: string; _run_id: string }
        Returns: Json
      }
      attribution_set_source: {
        Args: {
          _by?: string
          _country: string
          _month: string
          _source: string
        }
        Returns: Json
      }
      attribution_unmatched_trend: {
        Args: { _months: string[] }
        Returns: {
          account_name: string
          country: string
          gmv_usd: number
          month: string
        }[]
      }
      attribution_unmatched_trend_json: {
        Args: { _months: string[] }
        Returns: Json
      }
      attribution_upload_rows_update: {
        Args: { _rows: Json; _upload_id: string }
        Returns: number
      }
      attribution_uploads_delete_all: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      attribution_vid_regs_for_country: {
        Args: { _country: string; _run_id: string }
        Returns: Json
      }
      attribution_vid_summary_count: {
        Args: { _month: string }
        Returns: number
      }
      attribution_vid_summary_json: {
        Args: {
          _limit?: number
          _month: string
          _offset?: number
          _run_id?: string
        }
        Returns: Json
      }
      attribution_vid_summary_page: {
        Args: {
          _after_country?: string
          _after_product?: string
          _after_vid?: string
          _limit?: number
          _month: string
          _run_id?: string
        }
        Returns: Json
      }
      attribution_write_run_keys: {
        Args: { _rows: Json; _run_id: string }
        Returns: number
      }
      co_owner_cache_get: {
        Args: { p_keys: string[]; p_month: string }
        Returns: Json
      }
      co_query: {
        Args: { p_countries: string[]; p_end: string; p_start: string }
        Returns: {
          clicks: number
          cost_c: number
          country: string
          days: Json
          gmv_c: number
          imps: number
          orders: number
          spu: string
          vid: string
        }[]
      }
      co_query_cached: {
        Args: { p_countries: string[]; p_end: string; p_start: string }
        Returns: Json
      }
      co_query_top: {
        Args: {
          p_countries: string[]
          p_end: string
          p_limit: number
          p_start: string
        }
        Returns: Json
      }
      co_query2: {
        Args: { p_countries: string[]; p_end: string; p_start: string }
        Returns: Json
      }
      co_slot: { Args: { t: string }; Returns: string }
      creator_registry_source_sheets: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      creator_tag_snapshot: { Args: { p_site: string }; Returns: Json }
      cron_log_req: { Args: { _job: string; _req: number }; Returns: number }
      cron_overview: { Args: Record<PropertyKey, never>; Returns: Json }
      db_size_bytes: { Args: Record<PropertyKey, never>; Returns: number }
      fin_day_init: { Args: Record<PropertyKey, never>; Returns: number }
      fin_hist_calc: { Args: Record<PropertyKey, never>; Returns: string }
      fin_hist_check_tick: { Args: { p_until: string }; Returns: string }
      fin_hist_lock_one: {
        Args: { p_site: string; p_ym: string }
        Returns: string
      }
      fin_hist_tick: { Args: Record<PropertyKey, never>; Returns: string }
      fin_panel_init: { Args: Record<PropertyKey, never>; Returns: number }
      fin_prune_step: { Args: { p_today?: string }; Returns: string }
      fin_refresh_month: {
        Args: { p_site: string; p_ym: string }
        Returns: undefined
      }
      fin_refresh_next: { Args: { p_budget_s?: number }; Returns: number }
      fin_refresh_pending: { Args: { p_site: string }; Returns: undefined }
      fin_tx_amounts: {
        Args: { raw: Json }
        Returns: {
          amount: number
          path: string
        }[]
      }
      fin_tx_ref: { Args: { raw: Json }; Returns: string }
      fin_unpaid_init: { Args: Record<PropertyKey, never>; Returns: number }
      fm_match: {
        Args: {
          p_bd: string
          p_conds: Json
          p_days: number
          p_q: string
          p_region: string
          p_shop: string
          p_site: string
        }
        Returns: {
          d: Json
          handle: string
          last_out: string
          lock_bd: string
          nickname: string
          owner: string
          reason: string
        }[]
      }
      fm_ok: { Args: { p_conds: Json; p_d: Json }; Returns: boolean }
      fm_page: {
        Args: {
          p_asc: boolean
          p_bd: string
          p_conds: Json
          p_days: number
          p_limit: number
          p_offset: number
          p_only: boolean
          p_q: string
          p_region: string
          p_shop: string
          p_site: string
          p_sort: string
        }
        Returns: Json
      }
      get_gmv_cron_secret: { Args: Record<PropertyKey, never>; Returns: string }
      gmv_api_upload_build: { Args: { _batch_id: string }; Returns: Json }
      gmv_attr_monthly_agg: {
        Args: {
          _end: string
          _limit?: number
          _offset?: number
          _start: string
        }
        Returns: {
          active_days: number
          cost: number
          country: string
          currency: string
          gross_revenue: number
          orders: number
          posted_at: string
          shop_content_type: string
          tt_account_name: string
          vid: string
        }[]
      }
      gmv_daily_agg: {
        Args: {
          _countries?: string[]
          _dim?: string
          _end: string
          _limit?: number
          _start: string
        }
        Returns: Json
      }
      gmv_daily_view: {
        Args: {
          _campaign?: string
          _countries?: string[]
          _creator?: string
          _end: string
          _limit?: number
          _spu?: string
          _start: string
          _view?: string
        }
        Returns: Json
      }
      jm_code: { Args: { p: string }; Returns: string }
      oh_chat_creator: { Args: { p_handle: string }; Returns: Json }
      oh_chat_stats: {
        Args: { p_from: string; p_group: string; p_shop?: string; p_to: string }
        Returns: Json
      }
      oh_claim: {
        Args: {
          p_day: string
          p_force?: boolean
          p_n: number
          p_shops: string[]
        }
        Returns: {
          day: string | null
          done: NonNullable<Json>
          errors: NonNullable<Json>
          fails: NonNullable<Json>
          last_step_at: string | null
          lock_until: string | null
          ok_at: NonNullable<Json>
          shop_id: string
          state: NonNullable<Json>
        }[]
        SetofOptions: {
          from: "*"
          to: "outreach_hub_shops"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      oh_comm_check: { Args: { p_from: string; p_to: string }; Returns: Json }
      oh_im_classify: { Args: { p_shop: string }; Returns: number }
      oh_im_put: {
        Args: { p_convs: Json; p_msgs: Json; p_shop: string }
        Returns: undefined
      }
      oh_key_creators: {
        Args: {
          p_days: number
          p_gmv: number
          p_mode: string
          p_orders: number
          p_samples: number
        }
        Returns: Json
      }
      oh_order_combos: { Args: { p_from: string; p_to: string }; Returns: Json }
      oh_order_vids: {
        Args: {
          p_from: string
          p_handle: string
          p_kind: string
          p_pid: string
          p_plan: string
          p_shop: string
          p_to: string
        }
        Returns: Json
      }
      oh_orders_day_done: {
        Args: {
          p_day: string
          p_shop: string
          p_today: string
          p_total: number
        }
        Returns: number
      }
      oh_orders_put: {
        Args: { p_items: Json; p_shop: string }
        Returns: undefined
      }
      oh_plan_detail: {
        Args: {
          p_creators: Json
          p_products: Json
          p_sig: string
          p_tc: string
        }
        Returns: undefined
      }
      oh_plans_close: {
        Args: { p_day: string; p_shop: string }
        Returns: undefined
      }
      oh_plans_put: {
        Args: { p_day: string; p_items: Json; p_live: boolean; p_shop: string }
        Returns: undefined
      }
      oh_plans_todo: {
        Args: { p_limit?: number; p_shop: string }
        Returns: string[]
      }
      oh_purge: { Args: Record<PropertyKey, never>; Returns: Json }
      oh_save: {
        Args: {
          p_done: Json
          p_errors: Json
          p_fails: Json
          p_ok: Json
          p_shop: string
          p_state: Json
        }
        Returns: undefined
      }
      pkg_apply: {
        Args: {
          p_claimed: string
          p_id: string
          p_items: Json
          p_last: string
          p_state: string
        }
        Returns: undefined
      }
      pkg_create: {
        Args: {
          p_asc: boolean
          p_bd: string
          p_by: string
          p_conds: Json
          p_days: number
          p_message: string
          p_n: number
          p_name: string
          p_q: string
          p_region: string
          p_shop: string
          p_site: string
          p_skip: string[]
          p_sort: string
        }
        Returns: Json
      }
      prod_day_init: { Args: Record<PropertyKey, never>; Returns: number }
      prod_day_read: {
        Args: { p_from: string; p_money: boolean; p_site: string; p_to: string }
        Returns: Json
      }
      review_alert_scan: { Args: { p_commit?: boolean }; Returns: Json }
      review_edit_list: {
        Args: {
          p_from: string
          p_limit: number
          p_offset: number
          p_q: string
          p_shops: string[]
          p_to: string
        }
        Returns: Json
      }
      review_effective: {
        Args: { p_q: string; p_shops: string[]; p_to: string }
        Returns: {
          d: string
          init: boolean
          orders: number
          product_id: string
          rated: boolean
          s1: number
          s2: number
          s3: number
          s4: number
          s5: number
          shop_key: string
        }[]
      }
      review_jm_export: {
        Args: {
          p_by: string
          p_file: string
          p_handles: string
          p_ids: string[]
        }
        Returns: Json
      }
      review_jm_fill: { Args: { p_since: string }; Returns: Json }
      review_jm_rows: {
        Args: { p_codes?: string[]; p_file?: string }
        Returns: Json
      }
      review_jm_summary: { Args: Record<PropertyKey, never>; Returns: Json }
      review_jm_undo: { Args: { p_by: string; p_file: string }; Returns: Json }
      review_list: {
        Args: {
          p_desc?: boolean
          p_from: string
          p_limit: number
          p_offset: number
          p_only?: boolean
          p_q: string
          p_shops: string[]
          p_sort?: string
          p_stars: number[]
          p_to: string
        }
        Returns: Json
      }
      review_match_products: {
        Args: { p_q: string }
        Returns: {
          product_id: string
          shop_key: string
        }[]
      }
      review_match_skus: {
        Args: { p_q: string }
        Returns: {
          product_id: string
          shop_key: string
          sku_id: string
        }[]
      }
      review_products_fill_sku: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      review_series: {
        Args: { p_from: string; p_q?: string; p_shops: string[]; p_to: string }
        Returns: Json
      }
      review_sku_table: {
        Args: { p_from: string; p_pid: string; p_shop: string; p_to: string }
        Returns: Json
      }
      review_table: {
        Args: { p_from: string; p_q?: string; p_shops: string[]; p_to: string }
        Returns: Json
      }
      review_texts_upsert: { Args: { p_rows: Json }; Returns: number }
      sample_apps_set_status: {
        Args: { p_items: Json; p_shop: string }
        Returns: number
      }
      sample_apps_stale: {
        Args: { p_run: string; p_shop: string }
        Returns: string[]
      }
      sample_apps_track: {
        Args: { p_items: Json; p_shop: string }
        Returns: number
      }
      sample_cache_append: {
        Args: {
          p_columns: Json
          p_cursor: Json
          p_errors: Json
          p_missing: Json
          p_reset: boolean
          p_rows: Json
          p_run: string
          p_shop: string
        }
        Returns: boolean
      }
      sample_cache_claim: {
        Args: { p_shop: string }
        Returns: {
          next_cursor: Json
          next_run: string
        }[]
      }
      sample_cache_fail: {
        Args: { p_error: string; p_shop: string }
        Returns: undefined
      }
      sample_creator_gmv: { Args: { p_handles: string[] }; Returns: Json }
      sample_note_set: {
        Args: { p_by: string; p_ids: string[]; p_note: string; p_shop: string }
        Returns: number
      }
      sample_order_fill: {
        Args: { p_limit?: number; p_shop: string }
        Returns: string[]
      }
      sample_order_set: {
        Args: { p_items: Json; p_shop: string }
        Returns: number
      }
      sp_activate: {
        Args: {
          p_by: string
          p_new: number[]
          p_off: number[]
          p_replace: number[]
        }
        Returns: Json
      }
      sp_overlap: { Args: { p_batch: number }; Returns: Json }
      sp_panel: { Args: Record<PropertyKey, never>; Returns: Json }
      sp_prune: { Args: { p_today?: string }; Returns: string }
      sp_refresh_month: {
        Args: { p_site: string; p_ym: string }
        Returns: undefined
      }
      sp_stage_done: { Args: { p_batch: number }; Returns: Json }
      swap_creator_ownership: { Args: { p_batch: string }; Returns: number }
      touch_overlaps: {
        Args: {
          p_bd: string
          p_days: Json
          p_from: string
          p_shop: string
          p_to: string
        }
        Returns: Json
      }
      verify_gmv_cron_key: { Args: { _key: string }; Returns: boolean }
      vp_claim: {
        Args: { p_by: string; p_id: string; p_kind: string; p_limit: number }
        Returns: string
      }
      vp_disconnect: { Args: { p_id: string }; Returns: number }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
