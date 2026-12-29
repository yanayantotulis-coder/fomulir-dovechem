import { supabase } from "@/integrations/supabase/client";
import { mergeWithEmpty, type ApplicationData } from "./form-schema";

export type ApplicationRecord = {
  id: string;
  user_id: string;
  position_applied: string | null;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  status: string;
  data: ApplicationData;
  submitted_at: string | null;
  updated_at: string;
  created_at: string;
};

export async function getCurrentUser() {
  const { data } = await supabase.auth.getUser();
  return data.user;
}

export async function fetchMyRoles(): Promise<string[]> {
  const user = await getCurrentUser();
  if (!user) return [];
  const { data } = await supabase.from("user_roles").select("role").eq("user_id", user.id);
  return (data ?? []).map((r) => r.role as string);
}

export async function fetchOrCreateMyApplication(): Promise<ApplicationRecord> {
  const user = await getCurrentUser();
  if (!user) throw new Error("Belum masuk");

  const { data: existing, error } = await supabase
    .from("applications")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true })
    .limit(1);
  if (error) throw error;

  if (existing && existing.length > 0) {
    const row = existing[0]!;
    return { ...row, data: mergeWithEmpty(row.data) } as ApplicationRecord;
  }

  const seed = mergeWithEmpty({
    personal: {
      fullName: (user.user_metadata?.["full_name"] as string) ?? "",
      email: user.email ?? "",
    },
  });
  const { data: created, error: insertError } = await supabase
    .from("applications")
    .insert({
      user_id: user.id,
      full_name: (user.user_metadata?.["full_name"] as string) ?? null,
      email: user.email ?? null,
      status: "draft",
      data: seed as never,
    })
    .select("*")
    .single();
  if (insertError) throw insertError;
  return { ...created, data: mergeWithEmpty(created.data) } as ApplicationRecord;
}

export async function saveApplication(
  id: string,
  data: ApplicationData,
  status?: "draft" | "submitted",
) {
  const personal = (data["personal"] ?? {}) as Record<string, unknown>;
  const payload: Record<string, unknown> = {
    data: data as never,
    full_name: (personal["fullName"] as string) || null,
    email: (personal["email"] as string) || null,
    phone: (personal["currentMobile"] as string) || null,
    position_applied: (personal["position"] as string) || null,
  };
  if (status) {
    payload["status"] = status;
    if (status === "submitted") payload["submitted_at"] = new Date().toISOString();
  }
  const { error } = await supabase.from("applications").update(payload as never).eq("id", id);
  if (error) throw error;
}

export async function fetchAllApplications(): Promise<ApplicationRecord[]> {
  const { data, error } = await supabase
    .from("applications")
    .select("*")
    .order("updated_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((row) => ({ ...row, data: mergeWithEmpty(row.data) })) as ApplicationRecord[];
}

export type DocumentRecord = {
  id: string;
  doc_type: string;
  file_name: string;
  file_path: string;
  created_at: string;
};

export async function fetchDocuments(applicationId: string): Promise<DocumentRecord[]> {
  const { data, error } = await supabase
    .from("application_documents")
    .select("id, doc_type, file_name, file_path, created_at")
    .eq("application_id", applicationId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function uploadDocument(
  applicationId: string,
  docType: string,
  file: File,
): Promise<void> {
  const user = await getCurrentUser();
  if (!user) throw new Error("Belum masuk");
  const safeName = file.name.replace(/[^\w.\-]/g, "_");
  const path = `${user.id}/${applicationId}/${docType}-${Date.now()}-${safeName}`;
  const { error: uploadError } = await supabase.storage
    .from("candidate-files")
    .upload(path, file, { upsert: false });
  if (uploadError) throw uploadError;

  const { error } = await supabase.from("application_documents").insert({
    application_id: applicationId,
    user_id: user.id,
    doc_type: docType,
    file_path: path,
    file_name: file.name,
  });
  if (error) throw error;

  if (docType === "photo") {
    await supabase.from("applications").update({ photo_path: path }).eq("id", applicationId);
  }
}

export async function openDocument(filePath: string) {
  const url = await getDocumentPreviewUrl(filePath);
  window.open(url, "_blank", "noopener");
  // Tab baru sudah memuat berkasnya; alamat sementara dilepas setelah itu.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Mengambil berkas dengan sesi pengguna saat ini (hak akses dicek setiap kali)
 * dan mengembalikan alamat lokal yang hanya berlaku di tab browser ini.
 * Tidak memakai tautan bertanda tangan, sehingga tidak ada tautan yang tetap
 * berlaku setelah hak akses dicabut. Pemanggil melepasnya dengan
 * URL.revokeObjectURL.
 */
export async function getDocumentPreviewUrl(filePath: string) {
  const { data, error } = await supabase.storage.from("candidate-files").download(filePath);
  if (error || !data) throw error ?? new Error("Gagal membuka dokumen");
  return URL.createObjectURL(data);
}

export async function deleteDocument(doc: DocumentRecord) {
  const { error } = await supabase.from("application_documents").delete().eq("id", doc.id);
  if (error) throw error;
  const { error: storageError } = await supabase.storage.from("candidate-files").remove([doc.file_path]);
  if (storageError) throw storageError;
}

/** Staff-only: hapus data lamaran kandidat beserta seluruh dokumennya. */
export async function deleteApplicationWithDocuments(applicationId: string) {
  const { data: docs, error: docsError } = await supabase
    .from("application_documents")
    .select("id, file_path")
    .eq("application_id", applicationId);
  if (docsError) throw docsError;

  const paths = (docs ?? []).map((d) => d.file_path);
  if (paths.length > 0) {
    const { error: delDocsError } = await supabase
      .from("application_documents")
      .delete()
      .eq("application_id", applicationId);
    if (delDocsError) throw delDocsError;
    await supabase.storage.from("candidate-files").remove(paths);
  }

  const { error } = await supabase.from("applications").delete().eq("id", applicationId);
  if (error) throw error;
}

export type CandidateLoginRecord = {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  created_at: string;
  updated_at: string;
};

export async function fetchStaffUserIds(): Promise<string[]> {
  const { data } = await supabase
    .from("user_roles")
    .select("user_id, role")
    .in("role", ["admin", "hr"]);
  return (data ?? []).map((r) => r.user_id);
}

export async function fetchAllCandidateLogins(): Promise<CandidateLoginRecord[]> {
  const [{ data, error }, staffIds] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, full_name, email, phone, created_at, updated_at")
      .order("created_at", { ascending: false }),
    fetchStaffUserIds(),
  ]);
  if (error) throw error;
  const staff = new Set(staffIds);
  return (data ?? []).filter((p) => !staff.has(p.id));
}

export type AllDocumentRecord = DocumentRecord & {
  application_id: string;
  user_id: string;
};

export async function fetchAllDocuments(): Promise<AllDocumentRecord[]> {
  const { data, error } = await supabase
    .from("application_documents")
    .select("id, doc_type, file_name, file_path, created_at, application_id, user_id")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function fetchAllProfiles(): Promise<CandidateLoginRecord[]> {
  const { data, error } = await supabase
    .from("profiles")
    .select("id, full_name, email, phone, created_at, updated_at")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

const isStaffRole = (roles: string[]) => roles.some((r) => r === "admin" || r === "hr");

/** Guard area kandidat: akun admin/HC dikeluarkan dan diarahkan ke login kandidat. */
export async function guardCandidateArea() {
  const { redirect } = await import("@tanstack/react-router");
  const roles = await fetchMyRoles();
  if (isStaffRole(roles)) {
    await supabase.auth.signOut();
    throw redirect({ to: "/auth" });
  }
}

/** Guard area admin: akun kandidat dikeluarkan dan diarahkan ke login admin. */
export async function guardStaffArea() {
  const { redirect } = await import("@tanstack/react-router");
  const roles = await fetchMyRoles();
  if (!isStaffRole(roles)) {
    await supabase.auth.signOut();
    throw redirect({ to: "/auth-admin" });
  }
}

export { isStaffRole };
