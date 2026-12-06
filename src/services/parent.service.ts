import { parentRepository } from '../repositories/parent.repository';
import { AuthTokenPayload } from '../types';
import type { ParentSearchQuery } from '../validators/parent.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { assertSchoolAccess } from './school-access.service';
import { toParentResponse } from './student.service';

export const parentService = {
  /**
   * Parents of the header school whose father's OR mother's Aadhaar equals `aadhar_no`.
   * Normally 0 or 1 result. Aadhaar numbers are returned masked.
   */
  async getParentDetails(query: ParentSearchQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, 'You can only access parents of your own school');
    const rows = await parentRepository.findByAadhaar(school.school_id, query.aadhar_no);

    return {
      parents: rows.map((parent) => ({
        matched_on: parent.father_aadhar_no === query.aadhar_no ? 'father_aadhar_no' : 'mother_aadhar_no',
        ...toParentResponse(parent),
      })),
    };
  },
};
