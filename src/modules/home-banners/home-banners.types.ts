/** A home page banner as the admin sees it (client-safe). */
export interface HomeBannerDto {
  id: string;
  title: string;
  subtitle: string | null;
  imageKey: string;
  imageUrl: string | null;
  thumbnailUrl: string | null;
  linkUrl: string;
  buttonLabel: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}
