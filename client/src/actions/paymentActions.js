// actions/paymentActions.js
import axios from 'axios';

const INITIATE_MPESA_PAYMENT_REQUEST = 'INITIATE_MPESA_PAYMENT_REQUEST';
const INITIATE_MPESA_PAYMENT_SUCCESS = 'INITIATE_MPESA_PAYMENT_SUCCESS';
const INITIATE_MPESA_PAYMENT_FAIL = 'INITIATE_MPESA_PAYMENT_FAIL';
const CHECK_MPESA_PAYMENT_STATUS_REQUEST = 'CHECK_MPESA_PAYMENT_STATUS_REQUEST';
const CHECK_MPESA_PAYMENT_STATUS_SUCCESS = 'CHECK_MPESA_PAYMENT_STATUS_SUCCESS';
const CHECK_MPESA_PAYMENT_STATUS_FAIL = 'CHECK_MPESA_PAYMENT_STATUS_FAIL';

export const initiateMpesaPayment = (paymentData) => async (dispatch, getState) => {
  try {
    dispatch({ type: INITIATE_MPESA_PAYMENT_REQUEST });

    const { userLogin: { userInfo } } = getState();

    const config = {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userInfo.token}`
      }
    };

    const { data } = await axios.post('/api/payments/mpesa/stk-push', paymentData, config);

    dispatch({
      type: INITIATE_MPESA_PAYMENT_SUCCESS,
      payload: data
    });

    return data;
  } catch (error) {
    dispatch({
      type: INITIATE_MPESA_PAYMENT_FAIL,
      payload: error.response && error.response.data.message 
        ? error.response.data.message 
        : error.message
    });
    throw error;
  }
};

export const checkMpesaPaymentStatus = (paymentId) => async (dispatch, getState) => {
  try {
    dispatch({ type: CHECK_MPESA_PAYMENT_STATUS_REQUEST });

    const { userLogin: { userInfo } } = getState();
    const config = {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userInfo.token}`
      }
    };

    const { data } = await axios.get(`/api/payments/${paymentId}/status`, config);
    dispatch({
      type: CHECK_MPESA_PAYMENT_STATUS_SUCCESS,
      payload: data
    });

    return data;
  } catch (error) {
    dispatch({
      type: CHECK_MPESA_PAYMENT_STATUS_FAIL,
      payload: error.response?.data?.message || error.message
    });
    throw error;
  }
};