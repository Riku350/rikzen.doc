import React from 'react';
import {
  Award,
  Briefcase,
  Car,
  CreditCard,
  FileSpreadsheet,
  FileText,
  Folder,
  Globe,
  GraduationCap,
  HeartPulse,
  Home,
  IdCard,
  Landmark,
  Shield,
  UserCheck,
  Vote,
} from 'lucide-react';
import type { FolderIconKey } from '../types/vault.ts';

interface Props {
  icon: FolderIconKey | string;
  className?: string;
}

export const FolderIcon: React.FC<Props> = ({ icon, className = 'h-5 w-5' }) => {
  switch (icon) {
    case 'id-card':
      return <IdCard className={className} />;
    case 'credit-card':
      return <CreditCard className={className} />;
    case 'vote':
      return <Vote className={className} />;
    case 'car':
      return <Car className={className} />;
    case 'globe':
      return <Globe className={className} />;
    case 'graduation-cap':
      return <GraduationCap className={className} />;
    case 'file-spreadsheet':
      return <FileSpreadsheet className={className} />;
    case 'award':
      return <Award className={className} />;
    case 'landmark':
      return <Landmark className={className} />;
    case 'user-check':
      return <UserCheck className={className} />;
    case 'home':
      return <Home className={className} />;
    case 'heart-pulse':
      return <HeartPulse className={className} />;
    case 'briefcase':
      return <Briefcase className={className} />;
    case 'shield':
      return <Shield className={className} />;
    case 'file-text':
      return <FileText className={className} />;
    case 'folder':
    default:
      return <Folder className={className} />;
  }
};
