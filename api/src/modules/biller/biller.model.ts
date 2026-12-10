
export enum BillerProtocol {
  RestJson = 'rest_json',
  SoapXml = 'soap_xml',
  AsyncRestJson = 'async_rest_json',
}

export enum BillerStatus {
  Active = 'active',
  Disabled = 'disabled',
}

export interface Biller {
  id: string;
  code: string;
  name: string;
  protocol: BillerProtocol;
  status: BillerStatus;
  timeout_seconds: number;
  created_at: Date;
}

export interface Service {
  id: string;
  biller_id: string;
  service_type: string;
  name: string;
  min_amount: string;
  max_amount: string;
  is_active: boolean;
}

export interface InputField {
  id: string;
  service_id: string;
  field_name: string;
  label: string;
  validation_regex: string | null;
  is_required: boolean;
}
