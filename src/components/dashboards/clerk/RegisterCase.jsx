
import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import {
  FaUpload,
  FaFile,
  FaTimes,
  FaCheckCircle,
  FaArrowLeft,
  FaRobot,
  FaSpinner
} from 'react-icons/fa';

import {
  ref,
  push,
  set,
  update,
  serverTimestamp
} from 'firebase/database';

import { auth, db } from '../../../firebase';
import GlassCard from '../../common/GlassCard';

const RegisterCase = () => {
  const navigate = useNavigate();
  const user = auth.currentUser;

  const API_BASE_URL =
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1'
      ? 'http://127.0.0.1:8000'
      : 'http://192.168.43.223:8000';

  const [formData, setFormData] = useState({
    caseTitle: '',
    filingDate: new Date().toISOString().split('T')[0],
    parties: '',
    description: '',
    documents: []
  });

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [submittedCaseId, setSubmittedCaseId] = useState('');

  const [predictedCaseType, setPredictedCaseType] = useState('');
  const [predictedPriority, setPredictedPriority] = useState('');
  const [predictedDuration, setPredictedDuration] = useState(null);
  const [priorityProbabilities, setPriorityProbabilities] = useState(null);
  const [priorityDisclaimer, setPriorityDisclaimer] = useState('');
  const [blockchainRegistered, setBlockchainRegistered] = useState(false);

  useEffect(() => {
    if (!user) navigate('/login');
  }, [user, navigate]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleFileUpload = (e) => {
    const files = Array.from(e.target.files || []);

    setFormData((prev) => ({
      ...prev,
      documents: [...prev.documents, ...files]
    }));

    e.target.value = '';
  };

  const removeFile = (index) => {
    setFormData((prev) => ({
      ...prev,
      documents: prev.documents.filter((_, i) => i !== index)
    }));
  };

  // SHA-256 document hash
  const generateDocumentHash = async (description, documents) => {
    if (!window.crypto?.subtle) {
      throw new Error('SHA-256 requires localhost or HTTPS.');
    }

    const fileData = [];

    for (const file of documents) {
      const buffer = await file.arrayBuffer();

      fileData.push({
        name: file.name,
        type: file.type,
        size: file.size,
        content: Array.from(new Uint8Array(buffer))
      });
    }

    const data = JSON.stringify({
      description,
      documents: fileData
    });

    const hashBuffer = await window.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(data)
    );

    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  };

  // Upload documents to FastAPI
  const uploadDocuments = async (caseId, files) => {
    if (!files.length) return [];

    const form = new FormData();
    form.append('caseId', caseId);

    files.forEach((file) => {
      form.append('files', file);
    });

    const response = await fetch(
      `${API_BASE_URL}/upload-case-documents`,
      {
        method: 'POST',
        body: form
      }
    );

    if (!response.ok) {
      throw new Error(`Document upload failed: ${await response.text()}`);
    }

    const result = await response.json();

    if (!result.success || !Array.isArray(result.documents)) {
      throw new Error('Document upload unsuccessful.');
    }

    return result.documents;
  };

  // Extract uploaded documents for AI
  const extractDocuments = async (files) => {
    const extracted = {
      text: '',
      pageCount: 0,
      wordCount: 0,
      characterCount: 0,
      sentenceCount: 0
    };

    if (!files.length) return extracted;

    const form = new FormData();
    files.forEach((file) => form.append('files', file));

    const response = await fetch(
      `${API_BASE_URL}/extract-case-documents`,
      {
        method: 'POST',
        body: form
      }
    );

    if (!response.ok) {
      throw new Error(`Document extraction failed: ${await response.text()}`);
    }

    const result = await response.json();

    if (!result.success) {
      throw new Error('Document extraction unsuccessful.');
    }

    const docs = result.documents || [];

    extracted.text = docs.map((d) => d.text || '').join('\n\n');
    extracted.pageCount = docs.reduce(
      (sum, d) => sum + Number(d.page_count || 0), 0
    );
    extracted.wordCount = docs.reduce(
      (sum, d) => sum + Number(d.word_count || 0), 0
    );
    extracted.characterCount = docs.reduce(
      (sum, d) => sum + Number(d.character_count || 0), 0
    );
    extracted.sentenceCount = docs.reduce(
      (sum, d) => sum + Number(d.sentence_count || 0), 0
    );

    return extracted;
  };

  const createNotification = async (receiverId, data) => {
    if (!receiverId) return;

    const notificationRef = ref(db, `notifications/${receiverId}`);
    const key = push(notificationRef).key;

    if (!key) return;

    await set(ref(db, `notifications/${receiverId}/${key}`), {
      ...data,
      read: false,
      timestamp: serverTimestamp()
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    if (
      !formData.caseTitle.trim() ||
      !formData.filingDate ||
      !formData.parties.trim() ||
      !formData.description.trim()
    ) {
      setError('Please fill all required fields.');
      setLoading(false);
      return;
    }

    if (!user) {
      setError('Please login again.');
      setLoading(false);
      return;
    }

    let caseId = null;
    let caseSaved = false;

    try {
      // 1. Prepare case details
      const partiesArray = formData.parties
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);

      const description = [
        `Case Title: ${formData.caseTitle}`,
        `Parties: ${formData.parties}`,
        `Case Description: ${formData.description}`
      ].join('\n\n');

      const extracted = await extractDocuments(formData.documents);

      const completeDescription =
        `${description}\n\nUploaded Document Content:\n${extracted.text}`;

      const words = completeDescription.trim().split(/\s+/);
      const sentences = completeDescription
        .split(/[.!?]+/)
        .filter((s) => s.trim());

      const paragraphs = completeDescription
        .split(/\n+/)
        .filter((p) => p.trim());

      // 2. AI Case Classification
      // No manually selected case type. AI predicts it.
      const classificationPayload = {
        year: new Date().getFullYear(),
        page_count: extracted.pageCount || 1,
        word_count: words.length,
        character_count: completeDescription.length,
        sentence_count: sentences.length,
        paragraph_count: paragraphs.length,
        avg_word_per_page: words.length / (extracted.pageCount || 1),
        case_subtype: 'unknown',
        classification_confidence: 0,
        estimated_duration_days: 0,
        complexity_score: 0,
        case_age: 0,
        charges: '',
        number_of_parties: Math.max(partiesArray.length, 2),
        total_citations: 0,
        cases_cited_count: 0,
        statutes_cited_count: 0,
        foreign_citations: 0,
        is_appeal: 0,
        appeal_level: 'none',
        has_urdu: /[\u0600-\u06FF]/.test(completeDescription) ? 1 : 0,
        has_arabic: 0,
        has_multiple_parties: partiesArray.length > 2 ? 1 : 0,
        has_headnotes: 1,
        citation_pattern: 0,
        judges_mentioned: 'no',
        primary_judge: 'unknown',
        judge_count: 0,
        bench_size: 'single',
        expertise_constitutional: 'no',
        expertise_criminal: 'no',
        expertise_civil: 0,
        expertise_commercial: 0,
        expertise_family: 0,
        expertise_tax: 0,
        expertise_service: 0,
        expertise_election: 0,
        expertise_ip: 0,
        expertise_environmental: 0,
        primary_expertise_area: 'unknown',
        expertise_diversity_score: 0,
        workload_score: 0,
        hearing_count: 0,
        adjournment_count: 0,
        previous_citations: 0,
        pending_references: 0,
        judgment_complexity: 0,
        historical_cases_count: 0,
        efficiency_score: 0,
        case_judge_match_score: 0,
        workload_capacity_score: 0,
        assignment_priority: 'medium',
        description: completeDescription
      };

      const classificationResponse = await fetch(
        `${API_BASE_URL}/predict-case-classification`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(classificationPayload)
        }
      );

      if (!classificationResponse.ok) {
        throw new Error(
          `Case classification failed: ${await classificationResponse.text()}`
        );
      }

      const classificationResult = await classificationResponse.json();

      if (
        classificationResult.success === false ||
        !classificationResult.predicted_case_type
      ) {
        throw new Error(
          classificationResult.error ||
          'AI could not predict the case type.'
        );
      }

      const aiCaseType = String(
        classificationResult.predicted_case_type
      );

      setPredictedCaseType(aiCaseType);

      // 3. AI Duration Prediction
      const durationPayload = {
        year: new Date().getFullYear(),
        page_count: extracted.pageCount || 1,
        word_count: words.length,
        character_count: completeDescription.length,
        sentence_count: sentences.length,
        avg_word_per_page: words.length / (extracted.pageCount || 1),
        case_number: '',
        citation: '',
        judgment_date: '',
        judges: '',
        bench: '',
        headnotes: completeDescription,
        acts_referred: '',
        petitioner: partiesArray[0] || 'Unknown',
        respondent: partiesArray[1] || 'Unknown',
        case_type: aiCaseType,
        case_subtype: 'unknown',
        classification_confidence: 0.5,
        complexity_score: 0.5,
        case_age: 0,
        charges: '',
        sections_applied: '',
        penalties: '',
        imprisonment: '',
        fines: '',
        appellant: '',
        number_of_parties: Math.max(partiesArray.length, 2),
        total_citations: 0,
        cases_cited_count: 0,
        statutes_cited_count: 0,
        foreign_citations: 0,
        is_appeal: 0,
        appeal_level: 'none',
        has_multiple_parties: partiesArray.length > 2 ? 1 : 0,
        has_headnotes: 1,
        citation_pattern: '0'
      };

      const durationResponse = await fetch(
        `${API_BASE_URL}/predict-case-duration`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(durationPayload)
        }
      );

      if (!durationResponse.ok) {
        throw new Error(
          `Duration prediction failed: ${await durationResponse.text()}`
        );
      }

      const durationResult = await durationResponse.json();

      if (
        durationResult.success === false ||
        durationResult.predicted_duration_days == null
      ) {
        throw new Error(
          durationResult.error || 'AI duration prediction failed.'
        );
      }

      const durationDays = Number(
        durationResult.predicted_duration_days
      );

      setPredictedDuration(durationDays);

      // 4. AI Structured Priority
      const priorityPayload = {
        case_type: aiCaseType.trim().toLowerCase().replace(/[\s-]+/g, '_'),
        case_subtype: 'unknown',
        custody_or_detention: false,
        imminent_harm: false,
        vulnerable_person_immediate_risk: false,
        urgent_interim_relief: false,
        deadline_within_7_days: false,
        hearing_within_7_days: false,
        imminent_irreversible_harm: false,
        complexity_score: 0.5,
        estimated_duration_days: durationDays,
        pending_references_at_filing: 0
      };

      const priorityResponse = await fetch(
        `${API_BASE_URL}/predict-priority-structured`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(priorityPayload)
        }
      );

      if (!priorityResponse.ok) {
        throw new Error(
          `Priority prediction failed: ${await priorityResponse.text()}`
        );
      }

      const priorityResult = await priorityResponse.json();

      if (
        priorityResult.success === false ||
        !priorityResult.predicted_priority
      ) {
        throw new Error(
          priorityResult.error ||
          priorityResult.detail ||
          'AI priority prediction failed.'
        );
      }

      const priority = String(
        priorityResult.predicted_priority
      ).toUpperCase();

      setPredictedPriority(priority);
      setPriorityProbabilities(priorityResult.probabilities || null);
      setPriorityDisclaimer(priorityResult.disclaimer || '');

      // 5. Generate Case ID and document hash
      caseId = push(ref(db, 'cases')).key;

      if (!caseId) {
        throw new Error('Unable to generate case ID.');
      }

      const documentHash = await generateDocumentHash(
        completeDescription,
        formData.documents
      );

      // 6. Upload documents
      const uploadedDocuments = await uploadDocuments(
        caseId,
        formData.documents
      );

      // 7. Save case in Firebase
      const caseData = {
        id: caseId,

        userId: user.uid,
        userEmail: user.email || '',
        userDisplayName: user.displayName || 'Clerk',
        userRole: 'clerk',
        filedByRole: 'clerk',
        filedByClerk: true,

        registeredBy: user.uid,
        registeredByName: user.displayName || 'Clerk',
        registeredByRole: 'clerk',
        clerkId: user.uid,
        clerkName: user.displayName || 'Clerk',

        title: formData.caseTitle.trim(),
        caseTitle: formData.caseTitle.trim(),
        filingDate: formData.filingDate,
        parties: partiesArray,
        defendantName: partiesArray[1] || '',
        clientName: partiesArray[0] || '',
        description: formData.description.trim(),

        // AI predicted type: no manual case type
        caseType: aiCaseType,
        predictedCaseType: aiCaseType,
        selectedCaseType: null,

        predictedPriority: priority,
        priorityProbabilities: priorityResult.probabilities || null,
        priorityDisclaimer: priorityResult.disclaimer || '',
        priorityFeaturesUsed: priorityResult.features_used || priorityPayload,
        priorityFactors: priorityPayload,

        predictedDurationDays: durationDays,

        aiProcessed: true,
        aiProcessedAt: new Date().toISOString(),
        aiModel:
          'Case Classification + Structured Priority + Duration Models',

        documents: uploadedDocuments,
        documentNames: uploadedDocuments.map(
          (doc) => doc.fileName || doc.name || ''
        ),

        documentHash,
        updatedDocumentHash: documentHash,

        blockchainStatus: 'PENDING',
        blockchainRegisteredAt: null,
        blockchainMessage: 'Waiting for Hyperledger Fabric registration',

        status: 'Pending Judge Assignment',
        clerkApprovalStatus: 'Not Required',
        clerkDecisionAt: new Date().toISOString(),

        assignedJudge: null,
        assignedJudgeName: null,
        judgeAssignmentStatus: 'Pending',

        selectedLawyerId: null,
        selectedLawyerName: null,
        selectedLawyerType: null,
        lawyerRequestStatus: 'Not Requested',
        lawyerRequestId: null,
        assignedLawyer: null,
        assignedLawyerName: null,

        createdAt: serverTimestamp()
      };

      await set(ref(db, `cases/${caseId}`), caseData);
      caseSaved = true;

      // 8. Register case on Hyperledger Fabric
      const blockchainResponse = await fetch(
        `${API_BASE_URL}/blockchain/register-case`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            caseId,
            caseType: aiCaseType,
            documentHash,
            registeredBy: user.uid
          })
        }
      );

      if (!blockchainResponse.ok) {
        throw new Error(
          `Blockchain registration failed: ${await blockchainResponse.text()}`
        );
      }

      const blockchainResult = await blockchainResponse.json();

      if (blockchainResult.status !== 'success') {
        throw new Error(
          blockchainResult.message || 'Blockchain registration failed.'
        );
      }

      // 9. Register individual documents on Fabric
      for (const document of uploadedDocuments) {
        if (!document.documentHash) {
          throw new Error(
            `Document hash missing for ${document.fileName || document.name}`
          );
        }

        const docResponse = await fetch(
          `${API_BASE_URL}/blockchain/register-document`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              caseId,
              documentHash: document.documentHash,
              fileName: document.fileName || document.name,
              uploadedBy: user.uid
            })
          }
        );

        if (!docResponse.ok) {
          throw new Error(
            `Document blockchain registration failed: ${await docResponse.text()}`
          );
        }

        const docResult = await docResponse.json();

        if (docResult.success !== true) {
          throw new Error(
            docResult.message || 'Document blockchain registration failed.'
          );
        }
      }

      // 10. Update blockchain status
      await update(ref(db, `cases/${caseId}`), {
        blockchainStatus: 'REGISTERED',
        blockchainRegisteredAt: new Date().toISOString(),
        blockchainMessage:
          'Case and documents registered on Hyperledger Fabric'
      });

      setBlockchainRegistered(true);

      // 11. Record blockchain event
      try {
        await fetch(
          `${API_BASE_URL}/blockchain/record-case-event`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              caseId,
              eventType: 'CASE_REGISTERED',
              details: `Case registered by Clerk. AI Case Type: ${aiCaseType}.`,
              actorId: user.uid
            })
          }
        );
      } catch (historyError) {
        console.error('Blockchain history error:', historyError);
      }

      // 12. Notify registering Clerk
      await createNotification(user.uid, {
        type: 'clerk_case_registered',
        caseId,
        title: 'Case Registered Successfully',
        message:
          `Case ${caseId} registered. AI Case Type: ${aiCaseType}, Priority: ${priority}.`,
        caseType: aiCaseType,
        priority
      });

      setSubmittedCaseId(caseId);
      setSuccess(true);

      setTimeout(() => {
        navigate('/clerk-dashboard');
      }, 5000);

    } catch (err) {
      console.error('CLERK CASE REGISTRATION ERROR:', err);

      if (caseSaved && caseId) {
        try {
          await update(ref(db, `cases/${caseId}`), {
            blockchainStatus: 'FAILED',
            blockchainMessage:
              err.message || 'Blockchain registration failed'
          });
        } catch (updateError) {
          console.error('Firebase update error:', updateError);
        }
      }

      setError(err.message || 'Case registration failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <style>{`
        .dashboard-page {
          min-height: 100vh;
          padding: 2rem;
          display: flex;
          justify-content: center;
          background: linear-gradient(135deg,#E3F2FD,#BBDEFB,#90CAF9);
        }
        .dashboard-container { width: 100%; max-width: 900px; }
        .back-btn {
          display: inline-flex;
          align-items: center;
          gap: .5rem;
          padding: .7rem 1.2rem;
          border: none;
          border-radius: 30px;
          background: white;
          cursor: pointer;
          margin-bottom: 1.5rem;
          font-weight: 600;
        }
        .page-header { text-align: center; margin-bottom: 2rem; }
        .page-header h1 { font-size: 2.3rem; color: #1A1A1A; }
        .page-header p { color: #6B7280; }
        .form-card {
          background: rgba(255,255,255,.95) !important;
          padding: 2.5rem;
          border-radius: 18px;
        }
        .case-form { display: flex; flex-direction: column; gap: 1.3rem; }
        .form-group { display: flex; flex-direction: column; gap: .5rem; }
        .form-group label { font-weight: 600; color: #1A1A1A; }
        .form-group input, .form-group textarea {
          width: 100%;
          box-sizing: border-box;
          padding: .9rem 1rem;
          border: 2px solid #D1E8F5;
          border-radius: 12px;
          font-size: 1rem;
          background: white;
          outline: none;
          font-family: inherit;
        }
        .form-group textarea { min-height: 160px; resize: vertical; }
        .form-group input:focus, .form-group textarea:focus {
          border-color: #0288D1;
        }
        .info-box {
          padding: 1rem;
          border-radius: 12px;
          background: #E3F2FD;
          color: #01579B;
          display: flex;
          align-items: flex-start;
          gap: .7rem;
          line-height: 1.5;
        }
        .upload-area {
          padding: 2rem;
          border: 2px dashed #D1E8F5;
          border-radius: 12px;
          text-align: center;
          background: #FAFDFF;
        }
        .upload-label {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: .5rem;
          cursor: pointer;
          color: #6B7280;
        }
        .upload-label svg { font-size: 2rem; color: #0288D1; }
        .file-list { display: flex; flex-direction: column; gap: .5rem; margin-top: 1rem; }
        .file-item {
          display: flex;
          align-items: center;
          gap: .7rem;
          padding: .7rem 1rem;
          background: #F3F6FA;
          border-radius: 8px;
        }
        .file-item span { flex: 1; word-break: break-word; }
        .remove-file {
          border: none;
          background: transparent;
          color: #D32F2F;
          cursor: pointer;
        }
        .form-actions {
          display: flex;
          justify-content: flex-end;
          gap: 1rem;
          margin-top: 1rem;
        }
        .btn-secondary, .btn-primary {
          padding: .9rem 1.8rem;
          border: none;
          border-radius: 12px;
          font-weight: 700;
          cursor: pointer;
        }
        .btn-secondary { background: #EEEEEE; color: #222; }
        .btn-primary {
          background: linear-gradient(135deg,#4FC3F7,#0288D1);
          color: white;
        }
        .btn-primary:disabled { opacity: .6; cursor: not-allowed; }
        .error-message {
          padding: 1rem;
          background: #FFEBEE;
          color: #C62828;
          border-radius: 10px;
          overflow-wrap: anywhere;
        }
        .success-message { text-align: center; padding: 2rem; }
        .success-icon { font-size: 4rem; color: #00C853; }
        .ai-result {
          margin-top: 1.5rem;
          padding: 1.2rem;
          background: #E3F2FD;
          border-radius: 12px;
          line-height: 1.8;
          text-align: left;
          overflow-wrap: anywhere;
        }
        .ai-result strong { color: #01579B; }
        .case-id-text {
          margin-top: 1rem;
          padding: .7rem;
          background: #F3F6FA;
          border-radius: 8px;
          word-break: break-all;
        }
        @media(max-width:700px) {
          .dashboard-page { padding: 1rem; }
          .form-card { padding: 1.3rem; }
          .form-actions { flex-direction: column; }
          .form-actions button { width: 100%; }
        }
      `}</style>

      <div className="dashboard-page">
        <div className="dashboard-container">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
          >
            <button
              type="button"
              className="back-btn"
              onClick={() => navigate(-1)}
            >
              <FaArrowLeft /> Back
            </button>

            <div className="page-header">
              <h1>Register New Case</h1>
              <p>
                AI-Based Case Classification, Priority Prediction
                and Blockchain Registration
              </p>
            </div>

            <GlassCard className="form-card">
              {success ? (
                <div className="success-message">
                  <FaCheckCircle className="success-icon" />
                  <h2>Case Registered Successfully!</h2>

                  <div className="ai-result">
                    <strong><FaRobot /> AI Predicted Case Type:</strong>
                    <br />
                    {predictedCaseType}

                    <br /><br />
                    <strong>AI Predicted Priority:</strong>
                    <br />
                    {predictedPriority}

                    {priorityProbabilities && (
                      <>
                        <br /><br />
                        <strong>Priority Probabilities:</strong>
                        <ul>
                          {Object.entries(priorityProbabilities).map(
                            ([key, value]) => (
                              <li key={key}>
                                {key}: {Number(value).toFixed(2)}%
                              </li>
                            )
                          )}
                        </ul>
                      </>
                    )}

                    <br />
                    <strong>AI Estimated Duration:</strong>
                    <br />
                    {predictedDuration !== null
                      ? `${predictedDuration.toFixed(2)} days`
                      : 'Not available'}

                    {priorityDisclaimer && (
                      <p>{priorityDisclaimer}</p>
                    )}
                  </div>

                  <div
                    className="info-box"
                    style={{
                      marginTop: '1rem',
                      background: blockchainRegistered ? '#E8F5E9' : '#FFF3E0',
                      color: blockchainRegistered ? '#1B5E20' : '#E65100'
                    }}
                  >
                    <FaCheckCircle />
                    {blockchainRegistered
                      ? 'Registered on Hyperledger Fabric.'
                      : 'Blockchain registration not confirmed.'}
                  </div>

                  <p className="case-id-text">
                    Case ID: <strong>{submittedCaseId}</strong>
                  </p>

                  <p>Redirecting to Clerk Dashboard...</p>
                </div>
              ) : (
                <form className="case-form" onSubmit={handleSubmit}>
                  {error && (
                    <div className="error-message">{error}</div>
                  )}

                  <div className="form-group">
                    <label>Case Title *</label>
                    <input
                      type="text"
                      name="caseTitle"
                      value={formData.caseTitle}
                      onChange={handleChange}
                      placeholder="Enter case title"
                      required
                    />
                  </div>

                  <div className="form-group">
                    <label>Filing Date *</label>
                    <input
                      type="date"
                      name="filingDate"
                      value={formData.filingDate}
                      onChange={handleChange}
                      required
                    />
                  </div>

                  <div className="form-group">
                    <label>Parties (comma separated) *</label>
                    <input
                      type="text"
                      name="parties"
                      value={formData.parties}
                      onChange={handleChange}
                      placeholder="Plaintiff Name, Defendant Name"
                      required
                    />
                  </div>

                  <div className="form-group">
                    <label>Case Description *</label>
                    <textarea
                      name="description"
                      value={formData.description}
                      onChange={handleChange}
                      placeholder="Enter complete case details..."
                      required
                    />
                  </div>

                  <div className="info-box">
                    <FaRobot />
                    <span>
                      Case Type, Priority and Estimated Duration will
                      be automatically predicted by AI. You do not
                      need to select a case type manually.
                    </span>
                  </div>

                  <div className="form-group">
                    <label>Upload Case Documents</label>

                    <div className="upload-area">
                      <input
                        type="file"
                        id="clerkFileUpload"
                        multiple
                        accept=".pdf,.doc,.docx,.jpg,.jpeg,.png"
                        onChange={handleFileUpload}
                        style={{ display: 'none' }}
                      />

                      <label
                        htmlFor="clerkFileUpload"
                        className="upload-label"
                      >
                        <FaUpload />
                        <span>Click to upload documents</span>
                        <small>PDF, DOC, DOCX, JPG, PNG</small>
                      </label>
                    </div>

                    {formData.documents.length > 0 && (
                      <div className="file-list">
                        {formData.documents.map((file, index) => (
                          <div
                            className="file-item"
                            key={`${file.name}-${index}`}
                          >
                            <FaFile />
                            <span>{file.name}</span>
                            <button
                              type="button"
                              className="remove-file"
                              onClick={() => removeFile(index)}
                            >
                              <FaTimes />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="form-actions">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => navigate('/clerk-dashboard')}
                      disabled={loading}
                    >
                      Cancel
                    </button>

                    <button
                      type="submit"
                      className="btn-primary"
                      disabled={loading}
                    >
                      {loading ? (
                        <>
                          <FaSpinner /> AI & Blockchain Processing...
                        </>
                      ) : (
                        <>
                          <FaUpload /> Register Case
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )}
            </GlassCard>
          </motion.div>
        </div>
      </div>
    </>
  );
};

export default RegisterCase;
